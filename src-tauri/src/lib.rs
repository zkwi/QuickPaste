mod clipboard_formats;
mod diagnostics;
mod history;
mod image_capture;
mod metrics;
mod ocr;
mod qr;
mod system_actions;
mod updater;
mod user_settings;

/// 仅供仓库内 release 基准复用生产数据库路径；不会注册为 Tauri IPC。
#[doc(hidden)]
pub mod history_benchmark {
    use rusqlite::Connection;

    pub use crate::history::{
        CapacityPolicy, ClipboardFile, ClipboardFormat, CollectionScope, HistoryGlobalCounts,
        HistoryItem, HistoryMutation, HistoryPage, HistoryQuery,
    };

    pub fn initialize(connection: &mut Connection) -> Result<(), String> {
        crate::history::initialize_history_database(connection)
    }

    pub fn apply(connection: &mut Connection, mutation: HistoryMutation) -> Result<(), String> {
        crate::history::apply_history_mutation(connection, mutation).map(|_| ())
    }

    pub fn query(connection: &Connection, query: HistoryQuery) -> Result<HistoryPage, String> {
        crate::history::query_history(connection, query)
    }
}

#[cfg(any(test, not(target_os = "windows")))]
use std::borrow::Cow;
use std::{
    collections::{hash_map::DefaultHasher, HashMap, VecDeque},
    fs,
    hash::{Hash, Hasher},
    io::Cursor,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicIsize, AtomicU32, AtomicU64, Ordering},
        Arc, Mutex, OnceLock, RwLock, Weak,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

#[cfg(any(test, not(target_os = "windows")))]
use arboard::ImageData;
use arboard::{Clipboard, Error as ClipboardError};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use image::{
    codecs::png::{CompressionType as PngCompressionType, FilterType as PngFilterType, PngEncoder},
    ImageEncoder, ImageFormat, ImageReader, RgbaImage,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State, WindowEvent,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as AutostartManagerExt};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const CLIPBOARD_EVENT: &str = "clipboard://changed";
const PASTE_TARGET_EVENT: &str = "paste-target://changed";
const FILE_COPY_SOURCE_MISSING: &str = "file_copy_source_missing";
const TRAY_ID: &str = "quickpaste";
const TRAY_TOOLTIP: &str = "闪电剪贴板 QuickPaste";
const QUICK_PANEL_INVOKED_EVENT: &str = "quick-panel://invoked";
const LIBRARY_OPEN_REQUESTED_EVENT: &str = "library://open-requested";
const CAPTURE_STATE_EVENT: &str = "capture://state-changed";
const CAPTURE_AVAILABILITY_EVENT: &str = "capture://availability-changed";
const QUIT_REQUESTED_EVENT: &str = "app://quit-requested";
const UPDATE_CHECK_REQUESTED_EVENT: &str = "update://check-requested";
const APP_ICON_SIZE: u32 = 64;
const APP_ICON_CACHE_CAPACITY: usize = 256;
const DEFAULT_GLOBAL_SHORTCUT: &str = "Ctrl+Shift+V";
const ELEVATED_HELPER_REQUEST_TTL_MS: u64 = 30_000;
const ELEVATED_HELPER_WAIT_TIMEOUT_MS: u32 = 32_000;
const ELEVATED_PIPE_BUFFER_BYTES: u32 = 512;
const ELEVATED_REQUEST_MAX_BYTES: usize = 256;
// 已发布给一次性 helper 的安全协议标识保持稳定；它们不属于用户可见品牌。
const ELEVATED_HELPER_PROTOCOL_FLAG: &str = "--mypaste-elevated-paste";
const ELEVATED_PIPE_NAMESPACE: &str = "MyPaste.ElevatedPaste";
const MODIFIER_RELEASE_TIMEOUT: Duration = Duration::from_millis(1500);
const MODIFIER_RECHECK_TIMEOUT: Duration = Duration::from_millis(300);
const FOREGROUND_ACTIVATION_ATTEMPTS: usize = 50;
const FOREGROUND_ACTIVATION_RETRY_DELAY: Duration = Duration::from_millis(10);
const TARGET_ACTIVATION_SETTLE_DELAY: Duration = Duration::from_millis(100);
const CLIPBOARD_INITIALIZATION_ATTEMPTS: usize = 4;
const CLIPBOARD_INITIALIZATION_RETRY_DELAY: Duration = Duration::from_millis(250);
const CLIPBOARD_POLL_INTERVAL: Duration = Duration::from_millis(350);
const CLIPBOARD_WRITE_ATTEMPTS: usize = 6;
const CLIPBOARD_WRITE_RETRY_DELAY: Duration = Duration::from_millis(20);
static CLIPBOARD_ACCESS: Mutex<()> = Mutex::new(());
static PASTE_OPERATION: Mutex<()> = Mutex::new(());
const CLIPBOARD_READ_RETRY_DELAYS: [Duration; 4] = [
    Duration::from_millis(15),
    Duration::from_millis(30),
    Duration::from_millis(60),
    Duration::from_millis(100),
];
const CLIPBOARD_READ_BACKOFF: [Duration; 3] = [
    Duration::from_millis(800),
    Duration::from_secs(2),
    Duration::from_secs(5),
];
const REQUIRED_FORMAT_FAILURE_LIMIT: u8 = 3;
const QUICK_PANEL_SHELL_INSET_DIP: f64 = 16.0;
const QUICK_PANEL_VISIBLE_GAP_DIP: f64 = 12.0;
const QUICK_PANEL_COMPACT_SIZE_DIP: ScreenSize = ScreenSize::new(640, 440);
const LIBRARY_MIN_SIZE_DIP: ScreenSize = ScreenSize::new(640, 440);
const QUIT_FALLBACK_TIMEOUT: Duration = Duration::from_secs(4);
const TRAY_CLICK_AFTER_AUTO_HIDE_DEBOUNCE: Duration = Duration::from_millis(250);
static QUIT_REQUEST_COUNTER: AtomicU64 = AtomicU64::new(1);
#[cfg(target_os = "windows")]
static ELEVATED_HELPER_BUSY: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct ScreenPoint {
    x: i32,
    y: i32,
}

impl ScreenPoint {
    const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct ScreenSize {
    width: i32,
    height: i32,
}

impl ScreenSize {
    const fn new(width: i32, height: i32) -> Self {
        Self { width, height }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct ScreenRect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

impl ScreenRect {
    const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    const fn from_point(point: ScreenPoint) -> Self {
        Self::new(point.x, point.y, point.x, point.y)
    }

    fn is_valid_caret(self) -> bool {
        let width = i64::from(self.right) - i64::from(self.left);
        let height = i64::from(self.bottom) - i64::from(self.top);
        (0..=512).contains(&width)
            && (1..=1_024).contains(&height)
            && (-999_999..=999_999).contains(&self.left)
            && (-999_999..=999_999).contains(&self.top)
            && (-999_999..=999_999).contains(&self.right)
            && (-999_999..=999_999).contains(&self.bottom)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum WindowMode {
    Quick,
    Library,
}

impl WindowMode {
    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "quick" => Ok(Self::Quick),
            "library" => Ok(Self::Library),
            _ => Err(format!("未知窗口模式: {value}")),
        }
    }
}

#[derive(Clone)]
struct CurrentWindowMode(Arc<RwLock<WindowMode>>);

impl Default for CurrentWindowMode {
    fn default() -> Self {
        Self(Arc::new(RwLock::new(WindowMode::Quick)))
    }
}

impl CurrentWindowMode {
    fn get(&self) -> WindowMode {
        self.0.read().map(|mode| *mode).unwrap_or(WindowMode::Quick)
    }

    fn replace(&self, mode: WindowMode) {
        if let Ok(mut current) = self.0.write() {
            *current = mode;
        }
    }
}

#[derive(Clone, Default)]
struct CurrentQuickPanelSession(Arc<AtomicU64>);

impl CurrentQuickPanelSession {
    fn begin(&self) -> u64 {
        self.0.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn current(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }
}

#[derive(Clone, Default)]
struct QuickPanelPinned(Arc<AtomicBool>);

#[derive(Clone, Default)]
struct QrRuntimeState(Arc<AtomicBool>);

struct QrRuntimePermit(Arc<AtomicBool>);

impl QrRuntimeState {
    fn try_reserve(&self) -> Result<QrRuntimePermit, String> {
        self.0
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| QrRuntimePermit(self.0.clone()))
            .map_err(|_| "二维码识别正在进行".to_owned())
    }
}

impl Drop for QrRuntimePermit {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

#[derive(Clone, Default)]
struct LastQuickPanelAutoHide(Arc<Mutex<Option<Instant>>>);

impl LastQuickPanelAutoHide {
    fn record(&self, at: Instant) {
        if let Ok(mut last) = self.0.lock() {
            *last = Some(at);
        }
    }

    fn take_if_recent(&self, now: Instant) -> bool {
        let Ok(mut last) = self.0.lock() else {
            return false;
        };
        let suppressed = tray_click_suppressed_by_recent_auto_hide(*last, now);
        if suppressed {
            *last = None;
        }
        suppressed
    }
}

fn tray_click_suppressed_by_recent_auto_hide(
    last_auto_hidden_at: Option<Instant>,
    now: Instant,
) -> bool {
    last_auto_hidden_at
        .is_some_and(|at| now.saturating_duration_since(at) < TRAY_CLICK_AFTER_AUTO_HIDE_DEBOUNCE)
}

#[derive(Clone, Default)]
struct OnboardingWindowActive(Arc<AtomicBool>);

impl OnboardingWindowActive {
    fn get(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }

    fn set(&self, active: bool) {
        self.0.store(active, Ordering::Relaxed);
    }
}

fn should_auto_hide_quick_panel(
    mode: WindowMode,
    focused: bool,
    pinned: bool,
    onboarding_active: bool,
    native_window_foreground: bool,
) -> bool {
    mode == WindowMode::Quick
        && !focused
        && !pinned
        && !onboarding_active
        && !native_window_foreground
}

#[cfg(target_os = "windows")]
fn native_window_is_foreground<R: tauri::Runtime>(window: &tauri::Window<R>) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

    window
        .hwnd()
        .is_ok_and(|handle| unsafe { GetForegroundWindow() } == handle)
}

#[cfg(not(target_os = "windows"))]
fn native_window_is_foreground<R: tauri::Runtime>(_window: &tauri::Window<R>) -> bool {
    false
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum QuickPanelHotkeyAction {
    Hide,
    ShowAndSample,
}

fn quick_panel_hotkey_action(
    mode: WindowMode,
    visible: bool,
    minimized: bool,
) -> QuickPanelHotkeyAction {
    if mode == WindowMode::Quick && visible && !minimized {
        QuickPanelHotkeyAction::Hide
    } else {
        QuickPanelHotkeyAction::ShowAndSample
    }
}

fn should_toggle_quick_panel_on_hotkey(mode: WindowMode, visible: bool, minimized: bool) -> bool {
    quick_panel_hotkey_action(mode, visible, minimized) == QuickPanelHotkeyAction::Hide
}

fn window_size_dip(mode: WindowMode) -> ScreenSize {
    match mode {
        WindowMode::Quick => ScreenSize::new(800, 580),
        WindowMode::Library => ScreenSize::new(1080, 720),
    }
}

fn fit_window_size_to_work_area(
    desired_dip: ScreenSize,
    work_area: ScreenRect,
    scale: f64,
) -> ScreenSize {
    let available_width = (work_area.right - work_area.left).max(1);
    let available_height = (work_area.bottom - work_area.top).max(1);
    ScreenSize::new(
        ((desired_dip.width as f64 * scale).round() as i32).min(available_width),
        ((desired_dip.height as f64 * scale).round() as i32).min(available_height),
    )
}

fn window_min_size_native(
    mode: WindowMode,
    work_area: ScreenRect,
    scale: f64,
) -> Option<ScreenSize> {
    match mode {
        WindowMode::Quick => None,
        WindowMode::Library => Some(fit_window_size_to_work_area(
            LIBRARY_MIN_SIZE_DIP,
            work_area,
            scale,
        )),
    }
}

fn quick_panel_can_clear_anchor(
    anchor: ScreenRect,
    native_size: ScreenSize,
    native_work_area: ScreenRect,
    scale: f64,
) -> bool {
    let requested_inset = (QUICK_PANEL_SHELL_INSET_DIP * scale).round() as i32;
    let inset_x = requested_inset.clamp(0, ((native_size.width - 1) / 2).max(0));
    let inset_y = requested_inset.clamp(0, ((native_size.height - 1) / 2).max(0));
    let visible_width = (native_size.width - inset_x * 2).max(1);
    let visible_height = (native_size.height - inset_y * 2).max(1);
    let visible_work_area = ScreenRect::new(
        native_work_area.left.saturating_add(inset_x),
        native_work_area.top.saturating_add(inset_y),
        native_work_area.right.saturating_sub(inset_x),
        native_work_area.bottom.saturating_sub(inset_y),
    );
    let gap = (QUICK_PANEL_VISIBLE_GAP_DIP * scale).round() as i64;
    let visible_width = i64::from(visible_width);
    let visible_height = i64::from(visible_height);

    i64::from(anchor.right) + gap + visible_width <= i64::from(visible_work_area.right)
        || i64::from(anchor.left) - gap - visible_width >= i64::from(visible_work_area.left)
        || i64::from(anchor.bottom) + gap + visible_height <= i64::from(visible_work_area.bottom)
        || i64::from(anchor.top) - gap - visible_height >= i64::from(visible_work_area.top)
}

fn choose_quick_panel_size_dip(
    anchor: ScreenRect,
    work_area: ScreenRect,
    scale: f64,
) -> ScreenSize {
    let standard = window_size_dip(WindowMode::Quick);
    let standard_native = fit_window_size_to_work_area(standard, work_area, scale);
    if quick_panel_can_clear_anchor(anchor, standard_native, work_area, scale) {
        return standard;
    }

    let compact_native =
        fit_window_size_to_work_area(QUICK_PANEL_COMPACT_SIZE_DIP, work_area, scale);
    if quick_panel_can_clear_anchor(anchor, compact_native, work_area, scale) {
        return QUICK_PANEL_COMPACT_SIZE_DIP;
    }

    // 极小工作区或高缩放下，固定紧凑尺寸仍可能压住光标。分别尝试只收窄或
    // 只降低窗口，保留信息量更多且能避开锚点的方案；最终判定复用真实 DPI
    // 换算和可见 shell 边距，避免逻辑尺寸与实际位置不一致。
    [true, false]
        .into_iter()
        .filter_map(|shrink_width| {
            let maximum = if shrink_width {
                QUICK_PANEL_COMPACT_SIZE_DIP.width - 1
            } else {
                QUICK_PANEL_COMPACT_SIZE_DIP.height - 1
            };

            (1..=maximum).rev().find_map(|dimension| {
                let candidate = if shrink_width {
                    ScreenSize::new(dimension, QUICK_PANEL_COMPACT_SIZE_DIP.height)
                } else {
                    ScreenSize::new(QUICK_PANEL_COMPACT_SIZE_DIP.width, dimension)
                };
                let native_size = fit_window_size_to_work_area(candidate, work_area, scale);
                quick_panel_can_clear_anchor(anchor, native_size, work_area, scale)
                    .then_some(candidate)
            })
        })
        .max_by_key(|size| i64::from(size.width) * i64::from(size.height))
        .unwrap_or(QUICK_PANEL_COMPACT_SIZE_DIP)
}

fn place_window_near_anchor(
    anchor: ScreenRect,
    size: ScreenSize,
    work_area: ScreenRect,
    gap: i32,
) -> ScreenPoint {
    let max_x = (work_area.right - size.width).max(work_area.left);
    let max_y = (work_area.bottom - size.height).max(work_area.top);
    let right = anchor.right.saturating_add(gap);
    let left = anchor.left.saturating_sub(size.width).saturating_sub(gap);
    let below = anchor.bottom.saturating_add(gap);
    let above = anchor.top.saturating_sub(size.height).saturating_sub(gap);
    let x = if right.saturating_add(size.width) <= work_area.right {
        right
    } else if left >= work_area.left {
        left
    } else {
        right.clamp(work_area.left, max_x)
    }
    .clamp(work_area.left, max_x);
    let y = if below.saturating_add(size.height) <= work_area.bottom {
        below
    } else if above >= work_area.top {
        above
    } else {
        below.clamp(work_area.top, max_y)
    }
    .clamp(work_area.top, max_y);

    ScreenPoint::new(x, y)
}

fn anchor_monitor_point(
    anchor: ScreenRect,
    target_window_hint: Option<ScreenPoint>,
) -> ScreenPoint {
    fn axis(start: i32, end: i32, hint: Option<i32>) -> i32 {
        if end > start {
            let extent = i64::from(end) - i64::from(start);
            (i64::from(start) + extent / 2) as i32
        } else if hint.is_some_and(|hint| hint < start) {
            start.saturating_sub(1)
        } else {
            start
        }
    }

    ScreenPoint::new(
        axis(
            anchor.left,
            anchor.right,
            target_window_hint.map(|point| point.x),
        ),
        axis(
            anchor.top,
            anchor.bottom,
            target_window_hint.map(|point| point.y),
        ),
    )
}

fn place_quick_panel_window(
    anchor: ScreenRect,
    native_size: ScreenSize,
    native_work_area: ScreenRect,
    scale: f64,
) -> ScreenPoint {
    // WebView 的透明窗口比实际可见 shell 四边各大 16 DIP。先定位可见边框，再反推
    // 原生窗口左上角，避免视觉间距被透明区域额外放大。
    let requested_inset = (QUICK_PANEL_SHELL_INSET_DIP * scale).round() as i32;
    let inset_x = requested_inset.clamp(0, ((native_size.width - 1) / 2).max(0));
    let inset_y = requested_inset.clamp(0, ((native_size.height - 1) / 2).max(0));
    let visible_size = ScreenSize::new(
        (native_size.width - inset_x * 2).max(1),
        (native_size.height - inset_y * 2).max(1),
    );
    let visible_work_area = ScreenRect::new(
        native_work_area.left.saturating_add(inset_x),
        native_work_area.top.saturating_add(inset_y),
        native_work_area.right.saturating_sub(inset_x),
        native_work_area.bottom.saturating_sub(inset_y),
    );
    let visible_position = place_window_near_anchor(
        anchor,
        visible_size,
        visible_work_area,
        (QUICK_PANEL_VISIBLE_GAP_DIP * scale).round() as i32,
    );
    ScreenPoint::new(
        visible_position.x.saturating_sub(inset_x),
        visible_position.y.saturating_sub(inset_y),
    )
}

fn choose_caret_rect(
    gui_thread: Option<ScreenRect>,
    attached_thread: Option<ScreenRect>,
) -> Option<ScreenRect> {
    gui_thread
        .filter(|rect| rect.is_valid_caret())
        .or_else(|| attached_thread.filter(|rect| rect.is_valid_caret()))
}

fn choose_popup_anchor(
    caret: Option<ScreenRect>,
    pointer: Option<ScreenPoint>,
) -> Option<ScreenRect> {
    caret
        .filter(|rect| rect.is_valid_caret())
        .or_else(|| pointer.map(ScreenRect::from_point))
}

fn center_window_in_work_area(size: ScreenSize, work_area: ScreenRect) -> ScreenPoint {
    ScreenPoint::new(
        work_area.left + ((work_area.right - work_area.left - size.width).max(0) / 2),
        work_area.top + ((work_area.bottom - work_area.top - size.height).max(0) / 2),
    )
}

fn resolve_window_anchor_and_monitor_point(
    mode: WindowMode,
    preferred_anchor: Option<ScreenRect>,
    pointer: Option<ScreenPoint>,
    preferred_monitor_hint: Option<ScreenPoint>,
) -> (Option<ScreenRect>, Option<ScreenPoint>) {
    let anchor = preferred_anchor.or_else(|| pointer.map(ScreenRect::from_point));
    let monitor_point = match mode {
        WindowMode::Quick => anchor.map(|rect| anchor_monitor_point(rect, preferred_monitor_hint)),
        WindowMode::Library => pointer,
    };
    (anchor, monitor_point)
}

fn resolve_window_layout(
    mode: WindowMode,
    anchor: Option<ScreenRect>,
    work_area: ScreenRect,
    scale: f64,
) -> (ScreenSize, Option<ScreenSize>, ScreenPoint) {
    let desired = match (mode, anchor) {
        (WindowMode::Quick, Some(anchor)) => choose_quick_panel_size_dip(anchor, work_area, scale),
        (WindowMode::Quick, None) => window_size_dip(WindowMode::Quick),
        (WindowMode::Library, _) => window_size_dip(WindowMode::Library),
    };
    let size = fit_window_size_to_work_area(desired, work_area, scale);
    let minimum_size = window_min_size_native(mode, work_area, scale);
    let position = match (mode, anchor) {
        (WindowMode::Quick, Some(anchor)) => {
            place_quick_panel_window(anchor, size, work_area, scale)
        }
        (WindowMode::Quick, None) | (WindowMode::Library, _) => {
            center_window_in_work_area(size, work_area)
        }
    };
    (size, minimum_size, position)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum PasteStrategy {
    Direct,
    ElevatedHelper,
    CopyOnly,
}

fn choose_paste_strategy(
    current_process_elevated: bool,
    target_process_elevated: bool,
    elevated_helper_enabled: bool,
) -> PasteStrategy {
    if current_process_elevated {
        // 常驻主进程不应持有高完整性令牌；即使启动门禁被绕过，也不执行自动注入。
        PasteStrategy::CopyOnly
    } else if !target_process_elevated {
        PasteStrategy::Direct
    } else if elevated_helper_enabled {
        PasteStrategy::ElevatedHelper
    } else {
        PasteStrategy::CopyOnly
    }
}

fn paste_strategy_terminal_outcome(
    strategy: PasteStrategy,
    pasted: bool,
) -> metrics::PasteTerminalOutcome {
    match (strategy, pasted) {
        (PasteStrategy::Direct, true) => metrics::PasteTerminalOutcome::DirectSucceeded,
        (PasteStrategy::Direct, false) => metrics::PasteTerminalOutcome::DirectFailed,
        (PasteStrategy::ElevatedHelper, true) => metrics::PasteTerminalOutcome::ElevatedSucceeded,
        (PasteStrategy::ElevatedHelper, false) => metrics::PasteTerminalOutcome::ElevatedFailed,
        (PasteStrategy::CopyOnly, _) => metrics::PasteTerminalOutcome::ElevationDisabled,
    }
}

fn captured_snapshot_terminal_outcome(
    internal_write: bool,
    should_capture: bool,
    paused: bool,
    excluded: bool,
    payload_supported: bool,
    event_delivered: Option<bool>,
) -> metrics::CaptureTerminalOutcome {
    if internal_write {
        metrics::CaptureTerminalOutcome::InternalWrite
    } else if !should_capture {
        metrics::CaptureTerminalOutcome::Duplicate
    } else if paused {
        metrics::CaptureTerminalOutcome::Paused
    } else if excluded {
        metrics::CaptureTerminalOutcome::Excluded
    } else if !payload_supported {
        metrics::CaptureTerminalOutcome::ExternalFailed
    } else if event_delivered == Some(true) {
        metrics::CaptureTerminalOutcome::ExternalDelivered
    } else {
        metrics::CaptureTerminalOutcome::ExternalFailed
    }
}

const ACCEPTANCE_METRICS_FLUSH_DELAY: Duration = Duration::from_millis(250);

#[derive(Clone)]
struct AcceptanceMetricsState {
    metrics: Arc<Mutex<metrics::AcceptanceMetrics>>,
    flush_scheduled: Arc<AtomicBool>,
    next_paste_operation_id: Arc<AtomicU64>,
    next_capture_operation_id: Arc<AtomicU64>,
}

impl Default for AcceptanceMetricsState {
    fn default() -> Self {
        Self::new(metrics::AcceptanceMetrics::disabled())
    }
}

impl AcceptanceMetricsState {
    fn new(metrics: metrics::AcceptanceMetrics) -> Self {
        Self {
            metrics: Arc::new(Mutex::new(metrics)),
            flush_scheduled: Arc::new(AtomicBool::new(false)),
            next_paste_operation_id: Arc::new(AtomicU64::new(0)),
            next_capture_operation_id: Arc::new(AtomicU64::new(0)),
        }
    }

    fn enabled(app_data_root: impl AsRef<Path>) -> Self {
        Self::new(metrics::AcceptanceMetrics::enabled(app_data_root))
    }

    fn is_enabled(&self) -> bool {
        self.metrics
            .lock()
            .is_ok_and(|metrics| metrics.is_enabled())
    }

    fn start_quick_panel_session(&self, session_id: u64, started_at: Instant) -> bool {
        self.metrics
            .lock()
            .is_ok_and(|mut metrics| metrics.start_quick_panel_session(session_id, started_at))
    }

    fn acknowledge_quick_panel_first_frame(&self, session_id: u64) -> bool {
        let recorded = self.metrics.lock().is_ok_and(|mut metrics| {
            metrics.acknowledge_quick_panel_first_frame(session_id, Instant::now())
        });
        if recorded {
            self.schedule_flush();
        }
        recorded
    }

    fn record_paste_terminal(&self, outcome: metrics::PasteTerminalOutcome) -> bool {
        let Some(operation_id) = next_metrics_operation_id(&self.next_paste_operation_id) else {
            return false;
        };
        let recorded = self
            .metrics
            .lock()
            .is_ok_and(|mut metrics| metrics.record_paste_terminal(operation_id, outcome));
        if recorded {
            self.schedule_flush();
        }
        recorded
    }

    fn record_capture_terminal(&self, outcome: metrics::CaptureTerminalOutcome) -> bool {
        let Some(operation_id) = next_metrics_operation_id(&self.next_capture_operation_id) else {
            return false;
        };
        let recorded = self
            .metrics
            .lock()
            .is_ok_and(|mut metrics| metrics.record_capture_terminal(operation_id, outcome));
        if recorded {
            self.schedule_flush();
        }
        recorded
    }

    fn schedule_flush(&self) {
        if !self.is_enabled()
            || self
                .flush_scheduled
                .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                .is_err()
        {
            return;
        }

        let state = self.clone();
        thread::spawn(move || loop {
            thread::sleep(ACCEPTANCE_METRICS_FLUSH_DELAY);
            let flush_succeeded = state.flush_now();
            state.flush_scheduled.store(false, Ordering::Release);
            if !flush_succeeded {
                log::warn!("验收指标写入失败；业务流程继续运行");
                return;
            }

            let pending = state
                .metrics
                .lock()
                .is_ok_and(|metrics| metrics.has_pending_changes());
            if !pending
                || state
                    .flush_scheduled
                    .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                    .is_err()
            {
                return;
            }
        });
    }

    fn flush_now(&self) -> bool {
        self.metrics
            .lock()
            .is_ok_and(|mut metrics| metrics.flush(SystemTime::now()).is_ok())
    }
}

fn next_metrics_operation_id(counter: &AtomicU64) -> Option<u64> {
    counter
        .fetch_update(Ordering::AcqRel, Ordering::Acquire, |current| {
            (current < metrics::JS_MAX_SAFE_INTEGER).then_some(current + 1)
        })
        .ok()
        .map(|previous| previous + 1)
}

#[derive(Clone)]
struct CaptureControl(Arc<AtomicBool>);

#[derive(Clone, Default)]
struct CaptureHealth {
    available: Arc<AtomicBool>,
    initialized: Arc<AtomicBool>,
}

impl CaptureHealth {
    fn finish(&self, available: bool) {
        self.available.store(available, Ordering::Relaxed);
        self.initialized.store(true, Ordering::Relaxed);
    }

    fn snapshot(&self) -> CaptureAvailabilityPayload {
        CaptureAvailabilityPayload {
            available: self.available.load(Ordering::Relaxed),
            initialized: self.initialized.load(Ordering::Relaxed),
        }
    }
}

#[derive(Clone, Default)]
struct CaptureMenuItem(Arc<Mutex<Option<MenuItem<tauri::Wry>>>>);

impl CaptureMenuItem {
    fn replace(&self, item: MenuItem<tauri::Wry>) {
        if let Ok(mut current) = self.0.lock() {
            *current = Some(item);
        }
    }

    fn update(&self, paused: bool) {
        if let Ok(current) = self.0.lock() {
            if let Some(item) = current.as_ref() {
                let _ = item.set_text(capture_menu_text(paused));
            }
        }
    }
}

#[derive(Clone, Default)]
struct QuitRequested(Arc<AtomicU64>);

#[derive(Clone)]
struct ElevatedPasteEnabled(Arc<AtomicBool>);

#[derive(Clone, Default)]
struct CaptureExclusions(Arc<RwLock<Vec<String>>>);

#[derive(Clone)]
struct CurrentGlobalShortcut(Arc<Mutex<String>>);

impl Default for CurrentGlobalShortcut {
    fn default() -> Self {
        Self(Arc::new(Mutex::new(DEFAULT_GLOBAL_SHORTCUT.into())))
    }
}

impl CurrentGlobalShortcut {
    fn get(&self) -> String {
        self.0
            .lock()
            .map(|shortcut| shortcut.clone())
            .unwrap_or_else(|_| DEFAULT_GLOBAL_SHORTCUT.into())
    }

    fn replace(&self, shortcut: String) {
        if let Ok(mut current) = self.0.lock() {
            *current = shortcut;
        }
    }
}

impl CaptureExclusions {
    fn replace(&self, apps: Vec<String>) {
        let normalized = apps
            .into_iter()
            .map(|app| app.trim().to_lowercase())
            .filter(|app| !app.is_empty())
            .collect();
        if let Ok(mut current) = self.0.write() {
            *current = normalized;
        }
    }

    fn contains(&self, app: &str) -> bool {
        let normalized = app.trim().to_lowercase();
        self.0
            .read()
            .is_ok_and(|apps| apps.iter().any(|excluded| excluded == &normalized))
    }
}

fn parse_configured_shortcut(value: &str) -> Result<Shortcut, String> {
    let parts = value
        .split('+')
        .map(|part| part.trim().to_ascii_lowercase())
        .collect::<Vec<_>>();
    let has_ctrl = parts.iter().any(|part| part == "ctrl");
    let has_alt = parts.iter().any(|part| part == "alt");
    let has_shift = parts.iter().any(|part| part == "shift");
    let has_primary_modifier = has_ctrl || has_alt;
    if !has_primary_modifier {
        return Err("快捷键至少需要包含 Ctrl 或 Alt".into());
    }
    if [has_ctrl, has_alt, has_shift]
        .into_iter()
        .filter(|enabled| *enabled)
        .count()
        < 2
    {
        return Err("为避免占用常用编辑操作，快捷键至少需要两个修饰键".into());
    }
    let key = parts
        .iter()
        .rev()
        .find(|part| !matches!(part.as_str(), "ctrl" | "alt" | "shift" | "super" | "meta"))
        .map(String::as_str)
        .unwrap_or_default();
    let conflicts_with_windows = (has_alt && matches!(key, "space" | "tab" | "escape" | "f4"))
        || (has_ctrl && key == "escape")
        || (has_ctrl && has_alt && key == "delete");
    if conflicts_with_windows {
        return Err("该快捷键由 Windows 保留".into());
    }
    value.parse::<Shortcut>().map_err(|error| error.to_string())
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ShortcutUpdatePlan {
    AlreadyRegistered,
    RegisterOnly,
    Replace,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ShortcutUpdateStep {
    RegisterNext,
    UnregisterPrevious,
    CommitNext,
}

fn shortcut_update_steps(plan: ShortcutUpdatePlan) -> &'static [ShortcutUpdateStep] {
    match plan {
        ShortcutUpdatePlan::AlreadyRegistered => &[],
        ShortcutUpdatePlan::RegisterOnly => &[
            ShortcutUpdateStep::RegisterNext,
            ShortcutUpdateStep::CommitNext,
        ],
        ShortcutUpdatePlan::Replace => &[
            ShortcutUpdateStep::RegisterNext,
            ShortcutUpdateStep::UnregisterPrevious,
            ShortcutUpdateStep::CommitNext,
        ],
    }
}

fn shortcut_update_plan(
    previous: &str,
    next: &str,
    current_is_registered: bool,
) -> ShortcutUpdatePlan {
    if previous == next && current_is_registered {
        ShortcutUpdatePlan::AlreadyRegistered
    } else if !current_is_registered {
        ShortcutUpdatePlan::RegisterOnly
    } else {
        ShortcutUpdatePlan::Replace
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CaptureStatePayload {
    paused: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct CaptureAvailabilityPayload {
    available: bool,
    initialized: bool,
}

fn retry_with_delay<T>(
    attempts: usize,
    delay: Duration,
    mut operation: impl FnMut() -> Option<T>,
) -> Option<T> {
    for attempt in 0..attempts {
        if let Some(value) = operation() {
            return Some(value);
        }
        if attempt + 1 < attempts && !delay.is_zero() {
            thread::sleep(delay);
        }
    }
    None
}

fn capture_menu_text(paused: bool) -> &'static str {
    if paused {
        "恢复记录"
    } else {
        "暂停记录"
    }
}

fn initial_screen_capture_protection() -> bool {
    false
}

fn mark_quit_requested(requested: &AtomicU64, request_id: u64) -> bool {
    if request_id == 0 {
        return false;
    }
    requested
        .compare_exchange(0, request_id, Ordering::AcqRel, Ordering::Acquire)
        .is_ok()
}

fn cancel_quit_request(requested: &AtomicU64) {
    requested.store(0, Ordering::Release);
}

fn take_pending_quit(requested: &AtomicU64, request_id: u64) -> bool {
    requested
        .compare_exchange(request_id, 0, Ordering::AcqRel, Ordering::Acquire)
        .is_ok()
}

fn next_quit_request_id() -> u64 {
    loop {
        let request_id = QUIT_REQUEST_COUNTER.fetch_add(1, Ordering::Relaxed);
        if request_id != 0 {
            return request_id;
        }
    }
}

fn run_with_timeout<T: Send + 'static>(
    timeout: Duration,
    operation: impl FnOnce() -> T + Send + 'static,
) -> Option<T> {
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    thread::spawn(move || {
        let _ = sender.send(operation());
    });
    receiver.recv_timeout(timeout).ok()
}

#[derive(Clone, Debug)]
struct PasteTargetIdentity {
    window_handle: isize,
    focus_window_handle: Option<isize>,
    process_id: u32,
    captured_at: Instant,
}

#[derive(Clone, Debug)]
struct ForegroundPasteTargetSnapshot {
    identity: PasteTargetIdentity,
    source_app: Option<SourceAppIdentity>,
    elevated: bool,
}

fn foreground_target_is_eligible(
    window_handle: isize,
    process_id: u32,
    current_process_id: u32,
    own_window_handle: Option<isize>,
) -> bool {
    window_handle != 0
        && process_id != 0
        && process_id != current_process_id
        && own_window_handle != Some(window_handle)
}

#[derive(Clone, Default)]
struct PasteTarget(Arc<Mutex<Option<PasteTargetIdentity>>>);

impl PasteTarget {
    #[cfg(test)]
    fn remember(&self, window_handle: isize) {
        if window_handle == 0 {
            self.clear();
            return;
        }

        self.remember_with_pid_and_focus(
            window_handle,
            window_process_id(window_handle).unwrap_or_default(),
            None,
        );
    }

    #[cfg(test)]
    fn take(&self) -> Option<isize> {
        self.take_identity().map(|identity| identity.window_handle)
    }

    #[cfg(test)]
    fn remember_with_pid_and_focus(
        &self,
        window_handle: isize,
        process_id: u32,
        focus_window_handle: Option<isize>,
    ) {
        if let Ok(mut current) = self.0.lock() {
            *current = Some(PasteTargetIdentity {
                window_handle,
                focus_window_handle,
                process_id,
                captured_at: Instant::now(),
            });
        }
    }

    #[cfg(test)]
    fn take_identity(&self) -> Option<PasteTargetIdentity> {
        self.0.lock().ok()?.take()
    }

    fn snapshot(&self) -> Option<PasteTargetIdentity> {
        self.0.lock().ok()?.clone()
    }

    fn clear_if_current(&self, identity: &PasteTargetIdentity) -> bool {
        let Ok(mut current) = self.0.lock() else {
            return false;
        };
        let matches_activation = current.as_ref().is_some_and(|candidate| {
            candidate.window_handle == identity.window_handle
                && candidate.focus_window_handle == identity.focus_window_handle
                && candidate.process_id == identity.process_id
                && candidate.captured_at == identity.captured_at
        });
        if matches_activation {
            current.take();
        }
        matches_activation
    }

    fn refresh_if_newer(&self, identity: &PasteTargetIdentity) -> bool {
        let Ok(mut current) = self.0.lock() else {
            return false;
        };
        if current
            .as_ref()
            .is_some_and(|previous| previous.captured_at >= identity.captured_at)
        {
            return false;
        }
        *current = Some(identity.clone());
        true
    }

    fn clear(&self) {
        if let Ok(mut current) = self.0.lock() {
            *current = None;
        }
    }
}

fn friendly_app_name(executable_path: &str) -> String {
    let file_name = executable_path
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(executable_path);
    let process_name = file_name
        .strip_suffix(".exe")
        .or_else(|| file_name.strip_suffix(".EXE"))
        .unwrap_or(file_name);

    match process_name.to_ascii_lowercase().as_str() {
        "winword" => "Microsoft Word".into(),
        "excel" => "Microsoft Excel".into(),
        "powerpnt" => "Microsoft PowerPoint".into(),
        "outlook" => "Microsoft Outlook".into(),
        "msedge" => "Microsoft Edge".into(),
        "chrome" => "Google Chrome".into(),
        "code" => "Visual Studio Code".into(),
        "windowsterminal" => "Windows Terminal".into(),
        "wechat" => "微信".into(),
        "feishu" => "飞书".into(),
        "dingtalk" => "钉钉".into(),
        "wps" | "wpscloudsvr" => "WPS Office".into(),
        "notepad" => "Notepad".into(),
        "quickpaste" => "QuickPaste".into(),
        _ => process_name.into(),
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct SourceAppIdentity {
    name: String,
    icon: Option<String>,
}

struct AppIconCache {
    capacity: usize,
    entries: HashMap<String, Option<String>>,
    insertion_order: VecDeque<String>,
}

impl AppIconCache {
    fn new(capacity: usize) -> Self {
        Self {
            capacity,
            entries: HashMap::with_capacity(capacity),
            insertion_order: VecDeque::with_capacity(capacity),
        }
    }

    fn get(&self, key: &str) -> Option<Option<String>> {
        self.entries.get(key).cloned()
    }

    fn insert(&mut self, key: String, icon: Option<String>) {
        if self.capacity == 0 {
            return;
        }
        if let Some(existing) = self.entries.get_mut(&key) {
            if existing.is_none() || icon.is_some() {
                *existing = icon;
            }
            return;
        }

        while self.entries.len() >= self.capacity {
            let Some(oldest) = self.insertion_order.pop_front() else {
                break;
            };
            self.entries.remove(&oldest);
        }
        self.insertion_order.push_back(key.clone());
        self.entries.insert(key, icon);
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.entries.len()
    }
}

fn paste_target_label(source_app: Option<String>) -> String {
    source_app
        .filter(|source| {
            !source.eq_ignore_ascii_case("quickpaste") && !source.eq_ignore_ascii_case("mypaste")
        })
        .unwrap_or_default()
}

fn paste_target_presentation(source_app: Option<SourceAppIdentity>) -> (String, Option<String>) {
    let Some(source_app) = source_app else {
        return (String::new(), None);
    };
    let label = paste_target_label(Some(source_app.name));
    let icon = if label.is_empty() {
        None
    } else {
        source_app.icon
    };
    (label, icon)
}

#[derive(Debug, Eq, PartialEq)]
enum ClipboardSnapshot {
    Text(String),
    Package(clipboard_formats::FormatPackage),
    Image {
        width: usize,
        height: usize,
        bytes: Vec<u8>,
        png_bytes: Option<Vec<u8>>,
        omitted_formats: Vec<clipboard_formats::ClipboardFormatKind>,
    },
}

#[derive(Clone, Default)]
struct InternalClipboardWrites(Arc<Mutex<Option<InternalClipboardWrite>>>);

struct InternalClipboardWrite {
    signature: u64,
    sequence: Option<u64>,
    expires_at: Instant,
}

impl InternalClipboardWrites {
    fn begin(&self, snapshot: &ClipboardSnapshot) -> u64 {
        let signature = snapshot_signature(snapshot);
        if let Ok(mut pending) = self.0.lock() {
            *pending = Some(InternalClipboardWrite {
                signature,
                sequence: None,
                expires_at: Instant::now() + Duration::from_secs(2),
            });
        }
        signature
    }

    fn commit(&self, signature: u64, sequence: Option<u64>) {
        if let Ok(mut pending) = self.0.lock() {
            if let Some(change) = pending
                .as_mut()
                .filter(|change| change.signature == signature)
            {
                change.sequence = sequence;
            }
        }
    }

    fn cancel(&self, signature: u64) {
        if let Ok(mut pending) = self.0.lock() {
            if pending
                .as_ref()
                .is_some_and(|change| change.signature == signature)
            {
                *pending = None;
            }
        }
    }

    fn consume(&self, observed_sequence: Option<u64>, signature: u64) -> bool {
        self.take_observed(observed_sequence)
            .is_some_and(|change| change.signature == signature)
    }

    fn take_observed(&self, observed_sequence: Option<u64>) -> Option<InternalClipboardWrite> {
        let mut pending = self.0.lock().ok()?;
        let change = pending.as_ref()?;
        if Instant::now() > change.expires_at {
            *pending = None;
            return None;
        }
        // 系统序号是 32 位，短窗口内允许向前变化并跨越回绕。
        let observed_after_write = change.sequence.is_none_or(|written| {
            observed_sequence
                .is_some_and(|observed| (observed as u32).wrapping_sub(written as u32) < 1 << 31)
        });
        if !observed_after_write {
            return None;
        }
        // 观察到的新内容结束本次自写归因，之后相同内容可以由外部应用重新复制。
        pending.take()
    }
}

enum ClipboardReadAttempt<T> {
    Captured {
        snapshot: T,
        sequence: Option<u64>,
    },
    Ignored {
        package: clipboard_formats::FormatPackage,
        sequence: Option<u64>,
    },
    Retryable,
}

enum ClipboardReadOutcome<T> {
    Captured {
        snapshot: T,
        sequence: Option<u64>,
    },
    Ignored {
        package: clipboard_formats::FormatPackage,
        sequence: Option<u64>,
    },
    Exhausted,
}

struct ClipboardOmissionCandidate<'a> {
    package: &'a clipboard_formats::FormatPackage,
    sequence: Option<u64>,
}

fn monitor_omission_candidate<T>(
    outcome: &ClipboardReadOutcome<T>,
) -> Option<ClipboardOmissionCandidate<'_>> {
    match outcome {
        ClipboardReadOutcome::Ignored { package, sequence }
            if !package.omitted_formats.is_empty() =>
        {
            Some(ClipboardOmissionCandidate {
                package,
                sequence: *sequence,
            })
        }
        _ => None,
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CapturedClipboardPayload {
    kind: &'static str,
    content: String,
    captured_at: String,
    source_app: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_app_icon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    width: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    height: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    image_hash: Option<String>,
    formats: Vec<clipboard_formats::ClipboardFormatKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    html: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rtf_base64: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    files: Vec<clipboard_formats::CapturedFile>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    omitted_formats: Vec<clipboard_formats::ClipboardFormatKind>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PasteResult {
    copied: bool,
    pasted: bool,
    requires_elevation: bool,
    panel_hidden: bool,
    clipboard_changed: bool,
}

struct PasteAttempt {
    result: PasteResult,
    terminal_outcome: metrics::PasteTerminalOutcome,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PasteTargetPayload {
    session_id: u64,
    source_app: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_app_icon: Option<String>,
    elevated: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct QuickPanelInvocationPayload {
    session_id: u64,
    source_app: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_app_icon: Option<String>,
    elevated: bool,
}

fn cleared_paste_target_payload(session_id: u64) -> PasteTargetPayload {
    PasteTargetPayload {
        session_id,
        source_app: String::new(),
        source_app_icon: None,
        elevated: false,
    }
}

fn snapshot_signature(snapshot: &ClipboardSnapshot) -> u64 {
    let mut hasher = DefaultHasher::new();
    match snapshot {
        ClipboardSnapshot::Text(text) => {
            0_u8.hash(&mut hasher);
            clipboard_formats::plain_text_signature(text).hash(&mut hasher);
        }
        ClipboardSnapshot::Package(package) => {
            0_u8.hash(&mut hasher);
            clipboard_formats::package_signature(package).hash(&mut hasher);
        }
        ClipboardSnapshot::Image {
            width,
            height,
            bytes,
            ..
        } => {
            1_u8.hash(&mut hasher);
            width.hash(&mut hasher);
            height.hash(&mut hasher);
            bytes.hash(&mut hasher);
        }
    }
    hasher.finish()
}

fn clipboard_error_is_retryable(error: &ClipboardError) -> bool {
    match error {
        ClipboardError::ContentNotAvailable
        | ClipboardError::ClipboardNotSupported
        | ClipboardError::ConversionFailure => false,
        ClipboardError::ClipboardOccupied | ClipboardError::Unknown { .. } => true,
        _ => true,
    }
}

#[cfg(not(target_os = "windows"))]
fn read_clipboard_snapshot(
    clipboard: &mut Clipboard,
    _fallback_sequence: Option<u64>,
) -> ClipboardReadAttempt<ClipboardSnapshot> {
    let text_retryable = match clipboard.get_text() {
        Ok(text) if !text.is_empty() => {
            return ClipboardReadAttempt::Captured {
                snapshot: ClipboardSnapshot::Text(text),
                sequence: None,
            };
        }
        Ok(_) | Err(ClipboardError::ContentNotAvailable) => false,
        Err(error) => clipboard_error_is_retryable(&error),
    };

    match clipboard.get_image() {
        Ok(image)
            if image.width > 0
                && image.height > 0
                && image.bytes.len() == image.width * image.height * 4 =>
        {
            ClipboardReadAttempt::Captured {
                snapshot: ClipboardSnapshot::Image {
                    width: image.width,
                    height: image.height,
                    bytes: image.bytes.into_owned(),
                    png_bytes: None,
                    omitted_formats: Vec::new(),
                },
                sequence: None,
            }
        }
        Ok(_) => ClipboardReadAttempt::Ignored {
            package: clipboard_formats::FormatPackage::default(),
            sequence: None,
        },
        Err(error) if text_retryable || clipboard_error_is_retryable(&error) => {
            ClipboardReadAttempt::Retryable
        }
        Err(_) => ClipboardReadAttempt::Ignored {
            package: clipboard_formats::FormatPackage::default(),
            sequence: None,
        },
    }
}

#[cfg(target_os = "windows")]
fn complete_windows_image_fallback(
    mut package: clipboard_formats::FormatPackage,
    image_before: Option<u64>,
    image: ClipboardReadAttempt<ClipboardSnapshot>,
    after_image: Option<u64>,
) -> ClipboardReadAttempt<ClipboardSnapshot> {
    if after_image != image_before {
        diagnostics::clipboard_failure("sequence-changed");
        return ClipboardReadAttempt::Retryable;
    }
    match image {
        ClipboardReadAttempt::Captured {
            snapshot:
                ClipboardSnapshot::Image {
                    width,
                    height,
                    bytes,
                    png_bytes,
                    ..
                },
            ..
        } => {
            if !clipboard_formats::clipboard_rgba_layout_is_safe(width, height, bytes.len()) {
                if !package
                    .omitted_formats
                    .contains(&clipboard_formats::ClipboardFormatKind::Image)
                {
                    package
                        .omitted_formats
                        .push(clipboard_formats::ClipboardFormatKind::Image);
                }
                ClipboardReadAttempt::Ignored {
                    package,
                    sequence: after_image,
                }
            } else {
                ClipboardReadAttempt::Captured {
                    snapshot: ClipboardSnapshot::Image {
                        width,
                        height,
                        bytes,
                        png_bytes,
                        omitted_formats: package.omitted_formats,
                    },
                    sequence: after_image,
                }
            }
        }
        ClipboardReadAttempt::Captured { snapshot, .. } => ClipboardReadAttempt::Captured {
            snapshot,
            sequence: after_image,
        },
        ClipboardReadAttempt::Ignored { .. } => ClipboardReadAttempt::Ignored {
            package,
            sequence: after_image,
        },
        ClipboardReadAttempt::Retryable => ClipboardReadAttempt::Retryable,
    }
}

#[cfg(target_os = "windows")]
fn clipboard_package_allows_image_fallback(package: &clipboard_formats::FormatPackage) -> bool {
    !package
        .omitted_formats
        .contains(&clipboard_formats::ClipboardFormatKind::Image)
}

#[cfg(target_os = "windows")]
enum NativePngFallbackOutcome {
    Done(ClipboardReadAttempt<ClipboardSnapshot>),
    FallbackToArboard(clipboard_formats::FormatPackage),
}

#[cfg(target_os = "windows")]
fn complete_windows_native_png_read(
    mut package: clipboard_formats::FormatPackage,
    image_before: Option<u64>,
    png_read: clipboard_formats::WindowsClipboardPngRead,
    after_image: impl FnOnce() -> Option<u64>,
) -> NativePngFallbackOutcome {
    match png_read {
        clipboard_formats::WindowsClipboardPngRead::Captured { png, sequence } => {
            if sequence != image_before {
                diagnostics::clipboard_failure("sequence-changed");
                return NativePngFallbackOutcome::Done(ClipboardReadAttempt::Retryable);
            }
            match decode_clipboard_png_bytes(&png) {
                Ok((width, height, rgba_bytes)) => {
                    let image = ClipboardReadAttempt::Captured {
                        snapshot: ClipboardSnapshot::Image {
                            width,
                            height,
                            bytes: rgba_bytes,
                            png_bytes: Some(png),
                            omitted_formats: Vec::new(),
                        },
                        sequence,
                    };
                    NativePngFallbackOutcome::Done(complete_windows_image_fallback(
                        package,
                        image_before,
                        image,
                        after_image(),
                    ))
                }
                Err(_) => {
                    // 原生 PNG 已存在但损坏或超过 64 MiB/像素上限时直接忽略，不得回退到无解码限制的 arboard。
                    if !package
                        .omitted_formats
                        .contains(&clipboard_formats::ClipboardFormatKind::Image)
                    {
                        package
                            .omitted_formats
                            .push(clipboard_formats::ClipboardFormatKind::Image);
                    }
                    NativePngFallbackOutcome::Done(ClipboardReadAttempt::Ignored {
                        package,
                        sequence: image_before,
                    })
                }
            }
        }
        clipboard_formats::WindowsClipboardPngRead::Retryable => {
            NativePngFallbackOutcome::Done(ClipboardReadAttempt::Retryable)
        }
        clipboard_formats::WindowsClipboardPngRead::Absent => {
            NativePngFallbackOutcome::FallbackToArboard(package)
        }
    }
}

#[cfg(target_os = "windows")]
fn read_clipboard_snapshot(
    clipboard: &mut Clipboard,
    fallback_sequence: Option<u64>,
) -> ClipboardReadAttempt<ClipboardSnapshot> {
    let (omitted_package, image_before) =
        match clipboard_formats::read_format_package(fallback_sequence) {
            clipboard_formats::PackageReadOutcome::Captured { package, sequence } => {
                return ClipboardReadAttempt::Captured {
                    snapshot: ClipboardSnapshot::Package(package),
                    sequence,
                };
            }
            clipboard_formats::PackageReadOutcome::Retryable => {
                return ClipboardReadAttempt::Retryable;
            }
            clipboard_formats::PackageReadOutcome::Suppressed { package, sequence } => {
                return ClipboardReadAttempt::Ignored { package, sequence };
            }
            clipboard_formats::PackageReadOutcome::Ignored { package, sequence } => {
                if !clipboard_package_allows_image_fallback(&package) {
                    return ClipboardReadAttempt::Ignored { package, sequence };
                }
                (package, sequence)
            }
        };

    // clipboard-win guard 已由 read_format_package 释放；优先直读原生 PNG 避免二次编码。
    let omitted_package = match complete_windows_native_png_read(
        omitted_package,
        image_before,
        clipboard_formats::read_windows_clipboard_png(),
        clipboard_sequence,
    ) {
        NativePngFallbackOutcome::Done(attempt) => return attempt,
        NativePngFallbackOutcome::FallbackToArboard(package) => package,
    };

    // 仅当原生 PNG 格式不存在时，回退至 arboard（CF_DIBV5 / DIB）。
    let image = match clipboard.get_image() {
        Ok(image)
            if clipboard_formats::clipboard_rgba_layout_is_safe(
                image.width,
                image.height,
                image.bytes.len(),
            ) =>
        {
            ClipboardReadAttempt::Captured {
                snapshot: ClipboardSnapshot::Image {
                    width: image.width,
                    height: image.height,
                    bytes: image.bytes.into_owned(),
                    png_bytes: None,
                    omitted_formats: Vec::new(),
                },
                sequence: None,
            }
        }
        Ok(_) | Err(ClipboardError::ContentNotAvailable) => ClipboardReadAttempt::Ignored {
            package: clipboard_formats::FormatPackage::default(),
            sequence: None,
        },
        Err(error) if clipboard_error_is_retryable(&error) => {
            diagnostics::clipboard_failure("image-read");
            ClipboardReadAttempt::Retryable
        }
        Err(_) => ClipboardReadAttempt::Ignored {
            package: clipboard_formats::FormatPackage::default(),
            sequence: None,
        },
    };
    let after_image = clipboard_sequence();
    complete_windows_image_fallback(omitted_package, image_before, image, after_image)
}

#[cfg(test)]
fn retry_clipboard_snapshot_read<T>(
    attempts: usize,
    delay: Duration,
    mut read: impl FnMut() -> ClipboardReadAttempt<T>,
) -> ClipboardReadOutcome<T> {
    if attempts == 0 {
        return ClipboardReadOutcome::Exhausted;
    }
    let delays = vec![delay; attempts - 1];
    retry_clipboard_snapshot_read_with_delays(&delays, |_| read())
}

fn retry_clipboard_snapshot_read_with_delays<T>(
    delays: &[Duration],
    mut read: impl FnMut(bool) -> ClipboardReadAttempt<T>,
) -> ClipboardReadOutcome<T> {
    let attempts = delays.len() + 1;
    for attempt in 0..attempts {
        match read(attempt == delays.len()) {
            ClipboardReadAttempt::Captured { snapshot, sequence } => {
                return ClipboardReadOutcome::Captured { snapshot, sequence };
            }
            ClipboardReadAttempt::Ignored { package, sequence } => {
                return ClipboardReadOutcome::Ignored { package, sequence };
            }
            ClipboardReadAttempt::Retryable => {
                if let Some(&delay) = delays.get(attempt) {
                    if !delay.is_zero() {
                        thread::sleep(delay);
                    }
                }
            }
        }
    }
    ClipboardReadOutcome::Exhausted
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ClipboardExhaustionOutcome {
    Superseded,
    RetryScheduled,
    Dropped,
}

impl ClipboardExhaustionOutcome {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Superseded => "superseded",
            Self::RetryScheduled => "retry_scheduled",
            Self::Dropped => "dropped",
        }
    }

    fn should_log(self, throttle: &mut diagnostics::WarningThrottle, now: Instant) -> bool {
        match self {
            // 真正丢弃当前序号时绕过瞬态重试节流，避免线上静默吞掉丢包信号。
            Self::Dropped => true,
            Self::Superseded | Self::RetryScheduled => throttle.should_log(now),
        }
    }
}

struct ClipboardExhaustionResolution {
    outcome: ClipboardExhaustionOutcome,
    next_backoff: Option<ClipboardReadBackoff>,
    retired_sequence: Option<u64>,
    record_retry_exhausted: bool,
}

fn resolve_clipboard_exhaustion(
    previous_backoff: Option<ClipboardReadBackoff>,
    sequence: Option<u64>,
    observed: Option<u64>,
    reason: &str,
    now: Instant,
) -> ClipboardExhaustionResolution {
    if sequence.is_some() && observed.is_some() && sequence != observed {
        // 一轮中序号已变，不能把旧内容的失败归给新内容。
        return ClipboardExhaustionResolution {
            outcome: ClipboardExhaustionOutcome::Superseded,
            next_backoff: None,
            retired_sequence: None,
            record_retry_exhausted: previous_backoff.is_some(),
        };
    }

    let stable = sequence.filter(|_| sequence == observed);
    let next_backoff = ClipboardReadBackoff::after_failure(previous_backoff, stable, reason, now);
    if next_backoff.is_some() {
        ClipboardExhaustionResolution {
            outcome: ClipboardExhaustionOutcome::RetryScheduled,
            next_backoff,
            retired_sequence: None,
            record_retry_exhausted: false,
        }
    } else {
        ClipboardExhaustionResolution {
            outcome: ClipboardExhaustionOutcome::Dropped,
            next_backoff: None,
            retired_sequence: stable,
            record_retry_exhausted: true,
        }
    }
}

fn committed_clipboard_sequence<T>(
    previous: Option<u64>,
    outcome: &ClipboardReadOutcome<T>,
) -> Option<u64> {
    match outcome {
        ClipboardReadOutcome::Captured { sequence, .. }
        | ClipboardReadOutcome::Ignored { sequence, .. } => sequence.or(previous),
        ClipboardReadOutcome::Exhausted => previous,
    }
}

struct ClipboardReadBackoff {
    sequence: Option<u64>,
    delay_index: usize,
    required_format_failures: u8,
    retry_at: Instant,
}

impl ClipboardReadBackoff {
    fn after_failure(
        previous: Option<Self>,
        sequence: Option<u64>,
        reason: &str,
        now: Instant,
    ) -> Option<Self> {
        let previous = previous.filter(|state| state.sequence == sequence);
        let delay_index = previous.as_ref().map_or(0, |state| {
            (state.delay_index + 1).min(CLIPBOARD_READ_BACKOFF.len() - 1)
        });
        let required_format_failures = if reason == "required-format-read" {
            previous.map_or(1, |state| state.required_format_failures.saturating_add(1))
        } else {
            0
        };
        // 无法确认序号时仍可恢复；只跳过已确认且反复读不到必需格式的同一序号。
        if sequence.is_some() && required_format_failures >= REQUIRED_FORMAT_FAILURE_LIMIT {
            return None;
        }
        Some(Self {
            sequence,
            delay_index,
            required_format_failures,
            retry_at: now + CLIPBOARD_READ_BACKOFF[delay_index],
        })
    }

    fn file_fallback_sequence(&self, observed: Option<u64>) -> Option<u64> {
        self.sequence.filter(|_| {
            self.sequence == observed
                && self.required_format_failures + 1 >= REQUIRED_FORMAT_FAILURE_LIMIT
        })
    }

    fn is_waiting(&self, observed: Option<u64>, now: Instant) -> bool {
        (observed.is_none() || observed == self.sequence) && now < self.retry_at
    }

    fn remaining_delay(&self, now: Instant) -> Duration {
        self.retry_at
            .saturating_duration_since(now)
            .max(Duration::from_millis(10))
    }
}

fn committed_capture_signature(
    previous: Option<u64>,
    candidate: u64,
    capture_enabled: bool,
    event_delivered: bool,
) -> Option<u64> {
    if capture_enabled && event_delivered {
        Some(candidate)
    } else {
        previous
    }
}

fn should_capture_snapshot(
    observed_sequence: Option<u64>,
    previous_signature: Option<u64>,
    candidate_signature: u64,
) -> bool {
    observed_sequence.is_some() || previous_signature != Some(candidate_signature)
}

fn png_data_url(image: RgbaImage) -> Option<String> {
    if !clipboard_formats::clipboard_rgba_layout_is_safe(
        image.width() as usize,
        image.height() as usize,
        image.as_raw().len(),
    ) {
        return None;
    }
    let mut png = Vec::new();
    PngEncoder::new_with_quality(&mut png, PngCompressionType::Fast, PngFilterType::Sub)
        .write_image(
            image.as_raw(),
            image.width(),
            image.height(),
            image::ExtendedColorType::Rgba8,
        )
        .ok()?;
    if png.len() > clipboard_formats::MAX_CLIPBOARD_IMAGE_SOURCE_BYTES {
        return None;
    }
    Some(format!("data:image/png;base64,{}", STANDARD.encode(png)))
}

fn image_data_url(width: usize, height: usize, bytes: Vec<u8>) -> Option<String> {
    let width = u32::try_from(width).ok()?;
    let height = u32::try_from(height).ok()?;
    if !clipboard_formats::clipboard_rgba_layout_is_safe(
        width as usize,
        height as usize,
        bytes.len(),
    ) {
        return None;
    }
    let image = RgbaImage::from_raw(width, height, bytes)?;
    png_data_url(image)
}

/// Stable v1 identity for a decoded RGBA clipboard image. The version prefix and
/// little-endian u64 dimensions make this independent of Rust's process hasher
/// and of the machine word size.
fn image_capture_hash(width: usize, height: usize, bytes: &[u8]) -> Option<String> {
    use std::fmt::Write as _;

    let width_u32 = u32::try_from(width).ok()?;
    let height_u32 = u32::try_from(height).ok()?;
    if width_u32 == 0
        || height_u32 == 0
        || !clipboard_formats::clipboard_rgba_layout_is_safe(width, height, bytes.len())
    {
        return None;
    }
    let mut digest = Sha256::new();
    digest.update(b"QuickPaste:image-rgba:v1\0");
    digest.update((width as u64).to_le_bytes());
    digest.update((height as u64).to_le_bytes());
    digest.update(bytes);
    let digest = digest.finalize();
    let mut hash = String::with_capacity(digest.len() * 2);
    for byte in digest {
        write!(&mut hash, "{byte:02x}").ok()?;
    }
    Some(hash)
}

fn app_icon_png_data_url(width: u32, height: u32, bytes: Vec<u8>) -> Option<String> {
    if width == 0 || height == 0 {
        return None;
    }
    let expected_len = (width as usize)
        .checked_mul(height as usize)?
        .checked_mul(4)?;
    if bytes.len() != expected_len || bytes.chunks_exact(4).all(|pixel| pixel[3] == 0) {
        return None;
    }

    let image = RgbaImage::from_raw(width, height, bytes)?;
    let image = image::imageops::resize(
        &image,
        APP_ICON_SIZE,
        APP_ICON_SIZE,
        image::imageops::FilterType::Triangle,
    );
    png_data_url(image)
}

fn snapshot_payload(
    snapshot: ClipboardSnapshot,
    source_app: Option<SourceAppIdentity>,
) -> Option<CapturedClipboardPayload> {
    let captured_at = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let source_app = source_app.unwrap_or_else(|| SourceAppIdentity {
        name: "Windows 剪贴板".into(),
        icon: None,
    });
    match snapshot {
        ClipboardSnapshot::Text(content) => Some(CapturedClipboardPayload {
            kind: "text",
            content,
            captured_at,
            source_app: source_app.name,
            source_app_icon: source_app.icon,
            width: None,
            height: None,
            image_hash: None,
            formats: vec![clipboard_formats::ClipboardFormatKind::Text],
            html: None,
            rtf_base64: None,
            files: Vec::new(),
            omitted_formats: Vec::new(),
        }),
        ClipboardSnapshot::Package(mut package) => {
            let omitted_formats = std::mem::take(&mut package.omitted_formats);
            let payload = clipboard_formats::package_payload(package)?;
            Some(CapturedClipboardPayload {
                kind: payload.kind,
                content: payload.content,
                captured_at,
                source_app: source_app.name,
                source_app_icon: source_app.icon,
                width: None,
                height: None,
                image_hash: None,
                formats: payload.formats,
                html: payload.html,
                rtf_base64: payload.rtf_base64,
                files: payload.files,
                omitted_formats,
            })
        }
        ClipboardSnapshot::Image {
            width,
            height,
            bytes,
            png_bytes,
            omitted_formats,
        } => {
            let image_hash = image_capture_hash(width, height, &bytes)?;
            let content = match png_bytes {
                Some(raw_png)
                    if !raw_png.is_empty()
                        && raw_png.len() <= clipboard_formats::MAX_CLIPBOARD_IMAGE_SOURCE_BYTES =>
                {
                    format!("data:image/png;base64,{}", STANDARD.encode(raw_png))
                }
                _ => image_data_url(width, height, bytes)?,
            };
            Some(CapturedClipboardPayload {
                kind: "image",
                content,
                captured_at,
                source_app: source_app.name,
                source_app_icon: source_app.icon,
                width: Some(width),
                height: Some(height),
                image_hash: Some(image_hash),
                formats: vec![clipboard_formats::ClipboardFormatKind::Image],
                html: None,
                rtf_base64: None,
                files: Vec::new(),
                omitted_formats,
            })
        }
    }
}

#[cfg(target_os = "windows")]
fn foreground_window_handle() -> Option<isize> {
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

    let window = unsafe { GetForegroundWindow() };
    (!window.0.is_null()).then_some(window.0 as isize)
}

#[cfg(not(target_os = "windows"))]
fn foreground_window_handle() -> Option<isize> {
    None
}

#[cfg(target_os = "windows")]
fn window_process_id(window_handle: isize) -> Option<u32> {
    use windows::Win32::{Foundation::HWND, UI::WindowsAndMessaging::GetWindowThreadProcessId};

    let window = HWND(window_handle as *mut core::ffi::c_void);
    let mut process_id = 0_u32;
    unsafe { GetWindowThreadProcessId(window, Some(&mut process_id)) };
    (process_id != 0).then_some(process_id)
}

#[cfg(target_os = "windows")]
fn root_window_handle(window_handle: isize) -> Option<isize> {
    use windows::Win32::{
        Foundation::HWND,
        UI::WindowsAndMessaging::{GetAncestor, IsWindow, GA_ROOT},
    };

    let window = HWND(window_handle as *mut core::ffi::c_void);
    if !unsafe { IsWindow(Some(window)) }.as_bool() {
        return None;
    }
    let root = unsafe { GetAncestor(window, GA_ROOT) };
    (!root.0.is_null()).then_some(root.0 as isize)
}

#[cfg(not(target_os = "windows"))]
fn window_process_id(_window_handle: isize) -> Option<u32> {
    None
}

#[cfg(target_os = "windows")]
fn window_center_point(window_handle: isize) -> Option<ScreenPoint> {
    use windows::Win32::{
        Foundation::{HWND, RECT},
        UI::WindowsAndMessaging::GetWindowRect,
    };

    let mut rect = RECT::default();
    unsafe { GetWindowRect(HWND(window_handle as *mut core::ffi::c_void), &mut rect) }.ok()?;
    Some(ScreenPoint::new(
        (i64::from(rect.left) + (i64::from(rect.right) - i64::from(rect.left)) / 2) as i32,
        (i64::from(rect.top) + (i64::from(rect.bottom) - i64::from(rect.top)) / 2) as i32,
    ))
}

#[cfg(not(target_os = "windows"))]
fn window_center_point(_window_handle: isize) -> Option<ScreenPoint> {
    None
}

#[cfg(target_os = "windows")]
fn gui_thread_info_for_window(
    window_handle: isize,
) -> Option<(u32, windows::Win32::UI::WindowsAndMessaging::GUITHREADINFO)> {
    use windows::Win32::{
        Foundation::HWND,
        UI::WindowsAndMessaging::{GetGUIThreadInfo, GetWindowThreadProcessId, GUITHREADINFO},
    };

    let window = HWND(window_handle as *mut core::ffi::c_void);
    let thread_id = unsafe { GetWindowThreadProcessId(window, None) };
    if thread_id == 0 {
        return None;
    }
    let mut info = GUITHREADINFO {
        cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    unsafe { GetGUIThreadInfo(thread_id, &mut info) }.ok()?;
    Some((thread_id, info))
}

#[cfg(target_os = "windows")]
fn client_rect_to_screen(
    window: windows::Win32::Foundation::HWND,
    rect: windows::Win32::Foundation::RECT,
) -> Option<ScreenRect> {
    use windows::Win32::{Foundation::POINT, Graphics::Gdi::ClientToScreen};

    let mut top_left = POINT {
        x: rect.left,
        y: rect.top,
    };
    let mut bottom_right = POINT {
        x: rect.right,
        y: rect.bottom,
    };
    if !unsafe { ClientToScreen(window, &mut top_left) }.as_bool()
        || !unsafe { ClientToScreen(window, &mut bottom_right) }.as_bool()
    {
        return None;
    }

    Some(ScreenRect::new(
        top_left.x.min(bottom_right.x),
        top_left.y.min(bottom_right.y),
        top_left.x.max(bottom_right.x),
        top_left.y.max(bottom_right.y),
    ))
}

#[cfg(target_os = "windows")]
fn caret_rect_from_gui_thread(window_handle: isize) -> Option<ScreenRect> {
    let (_, info) = gui_thread_info_for_window(window_handle)?;
    let caret_window = if !info.hwndCaret.0.is_null() {
        info.hwndCaret
    } else {
        info.hwndFocus
    };
    if caret_window.0.is_null()
        || window_process_id(caret_window.0 as isize) != window_process_id(window_handle)
    {
        return None;
    }

    client_rect_to_screen(caret_window, info.rcCaret).filter(|rect| rect.is_valid_caret())
}

#[cfg(target_os = "windows")]
struct ThreadInputAttachment {
    current_thread_id: u32,
    target_thread_id: u32,
    attached: bool,
}

#[cfg(target_os = "windows")]
impl ThreadInputAttachment {
    fn new(target_thread_id: u32) -> Option<Self> {
        use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};

        let current_thread_id = unsafe { GetCurrentThreadId() };
        let attached = current_thread_id != target_thread_id;
        if attached
            && !unsafe { AttachThreadInput(current_thread_id, target_thread_id, true) }.as_bool()
        {
            return None;
        }
        Some(Self {
            current_thread_id,
            target_thread_id,
            attached,
        })
    }
}

#[cfg(target_os = "windows")]
impl Drop for ThreadInputAttachment {
    fn drop(&mut self) {
        if self.attached {
            use windows::Win32::System::Threading::AttachThreadInput;

            let _ =
                unsafe { AttachThreadInput(self.current_thread_id, self.target_thread_id, false) };
        }
    }
}

#[cfg(target_os = "windows")]
fn attach_to_foreground_thread() -> Option<ThreadInputAttachment> {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

    let foreground = unsafe { GetForegroundWindow() };
    if foreground.0.is_null() {
        return None;
    }
    let foreground_thread_id = unsafe { GetWindowThreadProcessId(foreground, None) };
    (foreground_thread_id != 0)
        .then(|| ThreadInputAttachment::new(foreground_thread_id))
        .flatten()
}

#[cfg(target_os = "windows")]
fn caret_rect_from_attached_thread(window_handle: isize) -> Option<ScreenRect> {
    use windows::Win32::{
        Foundation::{POINT, RECT},
        UI::{
            HiDpi::GetDpiForWindow,
            Input::KeyboardAndMouse::GetFocus,
            WindowsAndMessaging::{GetCaretPos, GetWindowThreadProcessId},
        },
    };

    let window = windows::Win32::Foundation::HWND(window_handle as *mut core::ffi::c_void);
    let target_thread_id = unsafe { GetWindowThreadProcessId(window, None) };
    if target_thread_id == 0 {
        return None;
    }
    let _attachment = ThreadInputAttachment::new(target_thread_id)?;
    let focus_window = unsafe { GetFocus() };
    if focus_window.0.is_null()
        || window_process_id(focus_window.0 as isize) != window_process_id(window_handle)
    {
        return None;
    }
    let mut caret = POINT::default();
    unsafe { GetCaretPos(&mut caret) }.ok()?;

    // GetCaretPos 只返回左上点；20 DIP 是 Ditto 同类回退路径使用的保守行高近似值。
    let dpi = unsafe { GetDpiForWindow(focus_window) };
    let caret_height = ((20.0 * f64::from(dpi.max(96)) / 96.0).round() as i32).max(1);
    client_rect_to_screen(
        focus_window,
        RECT {
            left: caret.x,
            top: caret.y,
            right: caret.x,
            bottom: caret.y.saturating_add(caret_height),
        },
    )
    .filter(|rect| rect.is_valid_caret())
}

#[cfg(target_os = "windows")]
fn caret_rect_is_near_window(rect: ScreenRect, window_handle: isize) -> bool {
    use windows::Win32::{
        Foundation::{HWND, RECT},
        UI::WindowsAndMessaging::GetWindowRect,
    };

    if !rect.is_valid_caret() {
        return false;
    }
    let mut window_rect = RECT::default();
    if unsafe {
        GetWindowRect(
            HWND(window_handle as *mut core::ffi::c_void),
            &mut window_rect,
        )
    }
    .is_err()
    {
        return false;
    }
    let tolerance = 64;
    rect.left >= window_rect.left.saturating_sub(tolerance)
        && rect.right <= window_rect.right.saturating_add(tolerance)
        && rect.top >= window_rect.top.saturating_sub(tolerance)
        && rect.bottom <= window_rect.bottom.saturating_add(tolerance)
}

#[cfg(target_os = "windows")]
fn text_caret_rect_for_window(
    window_handle: isize,
    expected_process_id: u32,
) -> Option<ScreenRect> {
    if foreground_window_handle() != Some(window_handle)
        || window_process_id(window_handle) != Some(expected_process_id)
    {
        return None;
    }

    // 这里只使用系统 Win32 焦点/插入点信息。不要调用 MSAA/UIA 提供程序：
    // 第三方可访问性/输入法组件可能参与进程内代理调用，其堆损坏会直接拖垮 QuickPaste。
    let gui_thread = caret_rect_from_gui_thread(window_handle)
        .filter(|rect| caret_rect_is_near_window(*rect, window_handle));
    let attached_thread = if gui_thread.is_none() {
        caret_rect_from_attached_thread(window_handle)
            .filter(|rect| caret_rect_is_near_window(*rect, window_handle))
    } else {
        None
    };

    if foreground_window_handle() != Some(window_handle)
        || window_process_id(window_handle) != Some(expected_process_id)
    {
        return None;
    }
    choose_caret_rect(gui_thread, attached_thread)
}

#[cfg(not(target_os = "windows"))]
fn text_caret_rect_for_window(
    _window_handle: isize,
    _expected_process_id: u32,
) -> Option<ScreenRect> {
    None
}

fn window_operation_result<T, E: std::fmt::Display>(
    operation: &str,
    result: Result<T, E>,
) -> Result<T, String> {
    result.map_err(|error| format!("{operation}: {error}"))
}

fn should_preposition_before_resize(
    current: Option<(ScreenPoint, f64)>,
    target: (ScreenPoint, f64),
) -> bool {
    current.is_some_and(|(current_pos, current_scale)| {
        current_pos != target.0 || (current_scale - target.1).abs() > 0.001
    })
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum WindowGeometryStep {
    PreClearMinSize,
    PrePosition,
    PreSize,
    SetMinSize,
    SetSize,
    SetPosition,
}

fn window_geometry_steps(cross_monitor: bool) -> &'static [WindowGeometryStep] {
    if cross_monitor {
        &[
            WindowGeometryStep::PreClearMinSize,
            WindowGeometryStep::PrePosition,
            WindowGeometryStep::PreSize,
            WindowGeometryStep::SetMinSize,
            WindowGeometryStep::SetSize,
            WindowGeometryStep::SetPosition,
        ]
    } else {
        &[
            WindowGeometryStep::SetMinSize,
            WindowGeometryStep::SetSize,
            WindowGeometryStep::SetPosition,
        ]
    }
}

fn set_window_mode_internal(
    app: &AppHandle,
    mode: WindowMode,
    preferred_anchor: Option<ScreenRect>,
    preferred_monitor_hint: Option<ScreenPoint>,
) -> Result<(), String> {
    use tauri::{PhysicalPosition, PhysicalSize, Position, Size};

    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "找不到主窗口".to_owned())?;
    let pointer = if mode == WindowMode::Library || preferred_anchor.is_none() {
        app.cursor_position()
            .or_else(|_| window.cursor_position())
            .ok()
            .map(|cursor| ScreenPoint::new(cursor.x.round() as i32, cursor.y.round() as i32))
    } else {
        None
    };
    let (anchor, monitor_point) = resolve_window_anchor_and_monitor_point(
        mode,
        preferred_anchor,
        pointer,
        preferred_monitor_hint,
    );
    let monitor = match monitor_point {
        Some(point) => app
            .monitor_from_point(point.x as f64, point.y as f64)
            .map_err(|error| error.to_string())?
            .or(app.primary_monitor().map_err(|error| error.to_string())?),
        None => app.primary_monitor().map_err(|error| error.to_string())?,
    }
    .ok_or_else(|| "找不到可用显示器".to_owned())?;
    let work = monitor.work_area();
    let scale = monitor.scale_factor();
    let margin = (16.0 * scale).round() as i32;
    let work_width = work.size.width as i32;
    let work_height = work.size.height as i32;
    let work_area = ScreenRect::new(
        work.position.x + margin,
        work.position.y + margin,
        work.position.x + work_width - margin,
        work.position.y + work_height - margin,
    );
    let (size, minimum_size, position) = resolve_window_layout(mode, anchor, work_area, scale);
    let width = size.width;
    let height = size.height;

    window_operation_result("退出最大化状态", window.unmaximize())?;
    let current_monitor = window.current_monitor().ok().flatten().map(|current| {
        let pos = current.position();
        (ScreenPoint::new(pos.x, pos.y), current.scale_factor())
    });
    let target_monitor = (
        ScreenPoint::new(monitor.position().x, monitor.position().y),
        scale,
    );
    let cross_monitor = should_preposition_before_resize(current_monitor, target_monitor);
    for step in window_geometry_steps(cross_monitor) {
        match step {
            WindowGeometryStep::PreClearMinSize => {
                // 跨屏/跨 DPI 切换时先解除旧最小尺寸，再迁移并缩放到目标尺寸，确保大窗口切小屏也完整落入目标显示器提前触发 WM_DPICHANGED。
                let _ = window.set_min_size(None::<Size>);
            }
            WindowGeometryStep::PrePosition | WindowGeometryStep::SetPosition => {
                window
                    .set_position(Position::Physical(PhysicalPosition::new(
                        position.x, position.y,
                    )))
                    .map_err(|error| error.to_string())?;
            }
            WindowGeometryStep::PreSize | WindowGeometryStep::SetSize => {
                window
                    .set_size(Size::Physical(PhysicalSize::new(
                        width as u32,
                        height as u32,
                    )))
                    .map_err(|error| error.to_string())?;
            }
            WindowGeometryStep::SetMinSize => {
                window
                    .set_min_size(minimum_size.map(|minimum| {
                        Size::Physical(PhysicalSize::new(
                            minimum.width as u32,
                            minimum.height as u32,
                        ))
                    }))
                    .map_err(|error| error.to_string())?;
            }
        }
    }
    window
        .set_resizable(mode == WindowMode::Library)
        .map_err(|error| error.to_string())?;
    window
        .set_always_on_top(mode == WindowMode::Quick)
        .map_err(|error| error.to_string())?;
    window
        .set_skip_taskbar(mode == WindowMode::Quick)
        .map_err(|error| error.to_string())?;
    if let Some(current_mode) = app.try_state::<CurrentWindowMode>() {
        current_mode.replace(mode);
    }
    Ok(())
}

fn enter_library_mode(app: &AppHandle) -> Result<(), String> {
    // 托盘已切到管理窗口时，前端的模式确认不应再次改变尺寸或覆盖用户的位置。
    if app.state::<CurrentWindowMode>().get() != WindowMode::Library {
        set_window_mode_internal(app, WindowMode::Library, None, None)?;
        clear_paste_target_and_notify(app, &app.state::<PasteTarget>());
    }
    Ok(())
}

#[tauri::command]
fn set_window_mode(mode: String, app: AppHandle) -> Result<(), String> {
    let mode = WindowMode::parse(&mode)?;
    if mode == WindowMode::Library {
        return enter_library_mode(&app);
    }
    set_window_mode_internal(&app, mode, None, None)?;
    if app.state::<QuickPanelPinned>().0.load(Ordering::Relaxed) {
        refresh_pinned_paste_target(&app, &app.state::<PasteTarget>());
    }
    Ok(())
}

#[tauri::command]
fn set_quick_panel_pinned(enabled: bool, app: AppHandle, pinned: State<'_, QuickPanelPinned>) {
    pinned.0.store(enabled, Ordering::Relaxed);
    if enabled {
        update_visible_pinned_paste_target(&app);
    }
}

#[tauri::command]
fn set_onboarding_window_active(
    enabled: bool,
    app: AppHandle,
    onboarding: State<'_, OnboardingWindowActive>,
) -> Result<(), String> {
    onboarding.set(enabled);
    if enabled {
        present_onboarding_window(&app)?;
    }
    Ok(())
}

fn quick_panel_ack_matches_current_session(
    current_session: &CurrentQuickPanelSession,
    session_id: u64,
) -> bool {
    session_id != 0 && current_session.current() == session_id
}

#[tauri::command]
fn record_quick_panel_first_frame(
    session_id: u64,
    current_session: State<'_, CurrentQuickPanelSession>,
    metrics: State<'_, AcceptanceMetricsState>,
) -> bool {
    if !quick_panel_ack_matches_current_session(&current_session, session_id) {
        return false;
    }
    metrics.acknowledge_quick_panel_first_frame(session_id)
}

#[cfg(target_os = "windows")]
fn process_image_path(process_id: u32) -> Option<PathBuf> {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt};
    use windows::{
        core::PWSTR,
        Win32::{
            Foundation::{CloseHandle, ERROR_INSUFFICIENT_BUFFER},
            System::Threading::{
                OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
                PROCESS_QUERY_LIMITED_INFORMATION,
            },
        },
    };

    if process_id == 0 {
        return None;
    }

    let process =
        unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process_id) }.ok()?;
    // 常规可执行路径远短于 512 UTF-16 单元，优先走栈缓冲避免每次 64 KiB 堆分配。
    let mut stack_buf = [0_u16; 512];
    let mut path_length = stack_buf.len() as u32;
    let stack_result = unsafe {
        QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            PWSTR(stack_buf.as_mut_ptr()),
            &mut path_length,
        )
    };
    let resolved = match stack_result {
        Ok(()) => Some(PathBuf::from(OsString::from_wide(
            &stack_buf[..path_length as usize],
        ))),
        Err(error) if error.code() == ERROR_INSUFFICIENT_BUFFER.to_hresult() => {
            let mut heap_buf = vec![0_u16; 32_768];
            let mut heap_len = heap_buf.len() as u32;
            unsafe {
                QueryFullProcessImageNameW(
                    process,
                    PROCESS_NAME_WIN32,
                    PWSTR(heap_buf.as_mut_ptr()),
                    &mut heap_len,
                )
            }
            .ok()
            .map(|()| PathBuf::from(OsString::from_wide(&heap_buf[..heap_len as usize])))
        }
        Err(_) => None,
    };
    let _ = unsafe { CloseHandle(process) };
    resolved
}

fn executable_icon_cache_key(path: &Path) -> String {
    let raw = path.to_string_lossy().replace('/', "\\");
    let stripped = if let Some(unc) = raw.strip_prefix("\\\\?\\UNC\\") {
        format!("\\\\{unc}")
    } else if let Some(unc) = raw.strip_prefix("\\\\?\\unc\\") {
        format!("\\\\{unc}")
    } else {
        raw.strip_prefix("\\\\?\\").unwrap_or(&raw).to_owned()
    };
    let is_unc = stripped.starts_with("\\\\");
    let mut normalized = String::with_capacity(stripped.len());
    if is_unc {
        normalized.push_str("\\\\");
    }
    let body = if is_unc { &stripped[2..] } else { &stripped };
    let mut prev_sep = false;
    for ch in body.chars() {
        if ch == '\\' {
            if !prev_sep {
                normalized.push('\\');
                prev_sep = true;
            }
        } else {
            prev_sep = false;
            for lower in ch.to_lowercase() {
                normalized.push(lower);
            }
        }
    }
    // 保留盘符根目录尾斜杠（如 `c:\`），其他路径去掉多余尾斜杠。
    while normalized.ends_with('\\') && normalized.len() > 3 && !(is_unc && normalized.len() <= 2) {
        normalized.pop();
    }
    normalized
}

#[cfg(target_os = "windows")]
fn shell_high_resolution_icon(
    path: &Path,
) -> Option<windows::Win32::UI::WindowsAndMessaging::HICON> {
    use std::{iter, os::windows::ffi::OsStrExt};
    use windows::{
        core::PCWSTR,
        Win32::{
            Storage::FileSystem::FILE_FLAGS_AND_ATTRIBUTES,
            UI::{
                Controls::{IImageList, ILD_TRANSPARENT},
                Shell::{
                    SHGetFileInfoW, SHGetImageList, SHFILEINFOW, SHGFI_SYSICONINDEX,
                    SHIL_EXTRALARGE, SHIL_JUMBO,
                },
            },
        },
    };

    let wide_path = path
        .as_os_str()
        .encode_wide()
        .chain(iter::once(0))
        .collect::<Vec<_>>();
    let mut file_info = SHFILEINFOW::default();
    let image_list = unsafe {
        SHGetFileInfoW(
            PCWSTR(wide_path.as_ptr()),
            FILE_FLAGS_AND_ATTRIBUTES(0),
            Some(&mut file_info),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_SYSICONINDEX,
        )
    };
    if image_list == 0 || file_info.iIcon < 0 {
        return None;
    }

    for image_list_size in [SHIL_JUMBO, SHIL_EXTRALARGE] {
        let Ok(image_list) = (unsafe { SHGetImageList::<IImageList>(image_list_size as i32) })
        else {
            continue;
        };
        if let Ok(icon) = unsafe { image_list.GetIcon(file_info.iIcon, ILD_TRANSPARENT.0) } {
            return Some(icon);
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn rgba_from_icon(
    icon: windows::Win32::UI::WindowsAndMessaging::HICON,
) -> Option<(u32, u32, Vec<u8>)> {
    use windows::{
        core::IUnknown,
        Win32::{
            Graphics::Imaging::{
                CLSID_WICImagingFactory, GUID_WICPixelFormat32bppRGBA, IWICImagingFactory,
                IWICPalette, WICBitmapDitherTypeNone, WICBitmapPaletteTypeCustom,
            },
            System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER},
        },
    };

    let factory: IWICImagingFactory = unsafe {
        CoCreateInstance(
            &CLSID_WICImagingFactory,
            None::<&IUnknown>,
            CLSCTX_INPROC_SERVER,
        )
    }
    .ok()?;
    let bitmap = unsafe { factory.CreateBitmapFromHICON(icon) }.ok()?;
    let converter = unsafe { factory.CreateFormatConverter() }.ok()?;
    unsafe {
        converter.Initialize(
            &bitmap,
            &GUID_WICPixelFormat32bppRGBA,
            WICBitmapDitherTypeNone,
            None::<&IWICPalette>,
            0.0,
            WICBitmapPaletteTypeCustom,
        )
    }
    .ok()?;

    let mut width = 0_u32;
    let mut height = 0_u32;
    unsafe { converter.GetSize(&mut width, &mut height) }.ok()?;
    let stride = width.checked_mul(4)?;
    let buffer_len = (stride as usize).checked_mul(height as usize)?;
    let mut rgba = vec![0_u8; buffer_len];
    unsafe { converter.CopyPixels(std::ptr::null(), stride, &mut rgba) }.ok()?;
    Some((width, height, rgba))
}

#[cfg(target_os = "windows")]
fn extract_app_icon_in_current_sta(path: &Path) -> Option<String> {
    use windows::Win32::{
        System::Com::{
            CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
        },
        UI::WindowsAndMessaging::DestroyIcon,
    };

    let com_initialized =
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) }.is_ok();
    let icon = shell_high_resolution_icon(path);
    let result = icon.and_then(|icon| {
        let rgba = rgba_from_icon(icon);
        let _ = unsafe { DestroyIcon(icon) };
        rgba.and_then(|(width, height, bytes)| app_icon_png_data_url(width, height, bytes))
    });
    if com_initialized {
        unsafe { CoUninitialize() };
    }
    result
}

#[cfg(target_os = "windows")]
fn extract_app_icon(path: &Path) -> Option<String> {
    use windows::Win32::{
        Foundation::RPC_E_CHANGED_MODE,
        System::Com::{
            CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
        },
        UI::WindowsAndMessaging::DestroyIcon,
    };

    // SHGetFileInfoW 需要 STA；若当前线程已初始化为 MTA 则切至独立 STA 线程提取。
    let init = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
    if init == RPC_E_CHANGED_MODE {
        let path = path.to_path_buf();
        return thread::spawn(move || extract_app_icon_in_current_sta(&path))
            .join()
            .ok()
            .flatten();
    }
    let com_initialized = init.is_ok();
    let icon = shell_high_resolution_icon(path);
    let result = icon.and_then(|icon| {
        let rgba = rgba_from_icon(icon);
        let _ = unsafe { DestroyIcon(icon) };
        rgba.and_then(|(width, height, bytes)| app_icon_png_data_url(width, height, bytes))
    });
    if com_initialized {
        unsafe { CoUninitialize() };
    }
    result
}

#[cfg(target_os = "windows")]
fn app_icon_cache() -> &'static Mutex<AppIconCache> {
    static CACHE: OnceLock<Mutex<AppIconCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(AppIconCache::new(APP_ICON_CACHE_CAPACITY)))
}

#[cfg(target_os = "windows")]
fn cached_app_icon_for_executable(path: &Path) -> Option<Option<String>> {
    let key = executable_icon_cache_key(path);
    app_icon_cache()
        .lock()
        .ok()
        .and_then(|cache| cache.get(&key))
}

#[cfg(target_os = "windows")]
fn app_icon_for_executable(path: &Path) -> Option<String> {
    let key = executable_icon_cache_key(path);
    let cache = app_icon_cache();
    if let Some(icon) = cache.lock().ok().and_then(|cache| cache.get(&key)) {
        return icon;
    }

    let icon = extract_app_icon(path);
    if let Ok(mut cache) = cache.lock() {
        cache.insert(key, icon.clone());
    }
    icon
}

#[cfg(target_os = "windows")]
fn source_app_identity_for_process_id(process_id: u32) -> Option<SourceAppIdentity> {
    let path = process_image_path(process_id)?;
    Some(SourceAppIdentity {
        name: friendly_app_name(path.to_string_lossy().as_ref()),
        icon: app_icon_for_executable(&path),
    })
}

#[cfg(target_os = "windows")]
fn source_app_identity_cached_for_process_id(
    process_id: u32,
) -> (Option<SourceAppIdentity>, Option<PathBuf>) {
    let Some(path) = process_image_path(process_id) else {
        return (None, None);
    };
    let name = friendly_app_name(path.to_string_lossy().as_ref());
    match cached_app_icon_for_executable(&path) {
        Some(icon) => (Some(SourceAppIdentity { name, icon }), None),
        None => (Some(SourceAppIdentity { name, icon: None }), Some(path)),
    }
}

#[cfg(not(target_os = "windows"))]
fn source_app_identity_for_process_id(_process_id: u32) -> Option<SourceAppIdentity> {
    None
}

#[cfg(not(target_os = "windows"))]
fn source_app_identity_cached_for_process_id(
    _process_id: u32,
) -> (Option<SourceAppIdentity>, Option<PathBuf>) {
    (None, None)
}

fn source_app_identity_for_window(window_handle: isize) -> Option<SourceAppIdentity> {
    window_process_id(window_handle).and_then(source_app_identity_for_process_id)
}

fn foreground_source_app() -> Option<SourceAppIdentity> {
    foreground_window_handle().and_then(source_app_identity_for_window)
}

fn choose_clipboard_source(
    clipboard_owner: Option<SourceAppIdentity>,
    foreground_app: impl FnOnce() -> Option<SourceAppIdentity>,
) -> Option<SourceAppIdentity> {
    clipboard_owner.or_else(foreground_app)
}

#[cfg(target_os = "windows")]
fn clipboard_owner_source_app() -> Option<SourceAppIdentity> {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetClipboardOwner() -> *mut core::ffi::c_void;
    }

    let window = unsafe { GetClipboardOwner() };
    (!window.is_null())
        .then_some(window as isize)
        .and_then(source_app_identity_for_window)
}

#[cfg(target_os = "windows")]
fn clipboard_owner_process_name() -> Option<String> {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetClipboardOwner() -> *mut core::ffi::c_void;
    }

    let window = unsafe { GetClipboardOwner() };
    let pid = (!window.is_null())
        .then_some(window as isize)
        .and_then(window_process_id)?;
    let path = process_image_path(pid)?;
    Some(friendly_app_name(path.to_string_lossy().as_ref()))
}

#[cfg(not(target_os = "windows"))]
fn clipboard_owner_source_app() -> Option<SourceAppIdentity> {
    None
}

#[cfg(not(target_os = "windows"))]
fn clipboard_owner_process_name() -> Option<String> {
    None
}

#[cfg(target_os = "windows")]
fn process_is_elevated(process: windows::Win32::Foundation::HANDLE) -> Option<bool> {
    use windows::Win32::{
        Foundation::{CloseHandle, HANDLE},
        Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY},
        System::Threading::OpenProcessToken,
    };

    let mut token = HANDLE::default();
    unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) }.ok()?;
    let mut elevation = TOKEN_ELEVATION::default();
    let mut returned_length = 0_u32;
    let result = unsafe {
        GetTokenInformation(
            token,
            TokenElevation,
            Some(&mut elevation as *mut _ as *mut core::ffi::c_void),
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut returned_length,
        )
    };
    let _ = unsafe { CloseHandle(token) };
    result.ok()?;
    Some(elevation.TokenIsElevated != 0)
}

#[cfg(target_os = "windows")]
fn current_process_is_elevated() -> Option<bool> {
    use windows::Win32::System::Threading::GetCurrentProcess;

    process_is_elevated(unsafe { GetCurrentProcess() })
}

#[cfg(not(target_os = "windows"))]
fn current_process_is_elevated() -> Option<bool> {
    Some(false)
}

fn main_process_startup_allowed(elevated: Option<bool>) -> bool {
    elevated == Some(false)
}

#[cfg(target_os = "windows")]
fn show_elevated_main_process_warning() {
    use std::{ffi::OsStr, os::windows::ffi::OsStrExt};
    use windows::{
        core::PCWSTR,
        Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONWARNING, MB_OK},
    };

    let title = OsStr::new("闪电剪贴板 QuickPaste")
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    let message = OsStr::new(
        "闪电剪贴板主程序不能以管理员身份常驻运行。\n\n请关闭后正常启动；向管理员窗口粘贴时，闪电剪贴板只会为该次操作请求授权。",
    )
    .encode_wide()
    .chain(Some(0))
    .collect::<Vec<_>>();
    let _ = unsafe {
        MessageBoxW(
            None,
            PCWSTR(message.as_ptr()),
            PCWSTR(title.as_ptr()),
            MB_OK | MB_ICONWARNING,
        )
    };
}

#[cfg(not(target_os = "windows"))]
fn show_elevated_main_process_warning() {}

#[cfg(target_os = "windows")]
fn process_id_is_elevated(process_id: u32) -> Option<bool> {
    use windows::Win32::{
        Foundation::CloseHandle,
        System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
    };

    let process =
        unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process_id) }.ok()?;
    let elevated = process_is_elevated(process);
    let _ = unsafe { CloseHandle(process) };
    elevated
}

#[cfg(not(target_os = "windows"))]
fn process_id_is_elevated(_process_id: u32) -> Option<bool> {
    Some(false)
}

#[cfg(target_os = "windows")]
fn window_is_elevated(window_handle: isize) -> Option<bool> {
    window_process_id(window_handle).and_then(process_id_is_elevated)
}

#[cfg(target_os = "windows")]
fn focused_child_window(window_handle: isize, process_id: u32) -> Option<isize> {
    use windows::Win32::{
        Foundation::HWND,
        UI::WindowsAndMessaging::{
            GetGUIThreadInfo, GetWindowThreadProcessId, IsWindow, GUITHREADINFO,
        },
    };

    let target = HWND(window_handle as *mut core::ffi::c_void);
    let thread_id = unsafe { GetWindowThreadProcessId(target, None) };
    if thread_id == 0 {
        return None;
    }
    let mut info = GUITHREADINFO {
        cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    if unsafe { GetGUIThreadInfo(thread_id, &mut info) }.is_err() {
        return None;
    }
    let focused = if info.hwndFocus.0.is_null() {
        target
    } else {
        info.hwndFocus
    };
    let focused_handle = focused.0 as isize;
    (unsafe { IsWindow(Some(focused)) }.as_bool()
        && window_process_id(focused_handle) == Some(process_id)
        && root_window_handle(focused_handle) == Some(window_handle))
    .then_some(focused_handle)
}

#[cfg(target_os = "windows")]
static RECENT_EXTERNAL_TARGET: OnceLock<PasteTarget> = OnceLock::new();

#[cfg(target_os = "windows")]
fn window_class_name(window_handle: isize) -> Option<String> {
    use windows::Win32::{Foundation::HWND, UI::WindowsAndMessaging::GetClassNameW};

    let mut buffer = [0_u16; 256];
    let window = HWND(window_handle as *mut core::ffi::c_void);
    let length = unsafe { GetClassNameW(window, &mut buffer) };
    (length > 0).then(|| String::from_utf16_lossy(&buffer[..length as usize]))
}

#[cfg(any(target_os = "windows", test))]
fn is_shell_surface(class: &str) -> bool {
    matches!(
        class,
        "Shell_TrayWnd"
            | "Shell_SecondaryTrayWnd"
            | "Progman"
            | "WorkerW"
            | "NotifyIconOverflowWindow"
            | "TopLevelWindowForOverflowXamlIsland"
            | "#32768"
    )
}

#[cfg(target_os = "windows")]
fn external_target_identity(window_handle: isize) -> Option<PasteTargetIdentity> {
    let window_handle = root_window_handle(window_handle)?;
    let process_id = window_process_id(window_handle)?;
    if !foreground_target_is_eligible(window_handle, process_id, std::process::id(), None)
        || is_shell_surface(&window_class_name(window_handle)?)
    {
        return None;
    }
    Some(PasteTargetIdentity {
        window_handle,
        focus_window_handle: focused_child_window(window_handle, process_id),
        process_id,
        captured_at: Instant::now(),
    })
}

#[cfg(target_os = "windows")]
static FOREGROUND_EVENT_HOOK: AtomicIsize = AtomicIsize::new(0);
#[cfg(target_os = "windows")]
static FOREGROUND_EVENT_HOOK_THREAD_ID: AtomicU32 = AtomicU32::new(0);

#[cfg(target_os = "windows")]
fn start_foreground_tracking(app: &AppHandle) {
    use windows::Win32::{
        Foundation::HWND,
        System::Threading::GetCurrentThreadId,
        UI::{
            Accessibility::{SetWinEventHook, HWINEVENTHOOK},
            WindowsAndMessaging::{
                EVENT_SYSTEM_FOREGROUND, WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS,
            },
        },
    };

    static TRACKING_APP: OnceLock<AppHandle> = OnceLock::new();

    unsafe extern "system" fn changed(
        _hook: HWINEVENTHOOK,
        _event: u32,
        window: HWND,
        _object: i32,
        _child: i32,
        _thread: u32,
        _time: u32,
    ) {
        let handle = window.0 as isize;
        // 忽略已排队但不再是前台的事件，避免用过期焦点覆盖刚记录的目标。
        if foreground_window_handle() == Some(handle) {
            if let Some(identity) = external_target_identity(handle) {
                RECENT_EXTERNAL_TARGET
                    .get_or_init(PasteTarget::default)
                    .refresh_if_newer(&identity);
                if let Some(app) = TRACKING_APP.get() {
                    update_visible_pinned_paste_target(app);
                }
            }
        }
    }

    let _ = TRACKING_APP.set(app.clone());
    if let Some(identity) = foreground_window_handle().and_then(external_target_identity) {
        RECENT_EXTERNAL_TARGET
            .get_or_init(PasteTarget::default)
            .refresh_if_newer(&identity);
    }
    // 此进程的 UI 线程在整个应用生命周期内接收进程外通知。
    let hook = unsafe {
        SetWinEventHook(
            EVENT_SYSTEM_FOREGROUND,
            EVENT_SYSTEM_FOREGROUND,
            None,
            Some(changed),
            0,
            0,
            WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
        )
    };
    if hook.0.is_null() {
        log::warn!("前台窗口跟踪不可用");
    } else {
        FOREGROUND_EVENT_HOOK_THREAD_ID.store(unsafe { GetCurrentThreadId() }, Ordering::Release);
        FOREGROUND_EVENT_HOOK.store(hook.0 as isize, Ordering::Release);
    }
}

#[cfg(target_os = "windows")]
fn unhook_foreground_tracking_on_owner_thread() -> bool {
    use windows::Win32::{
        System::Threading::GetCurrentThreadId,
        UI::Accessibility::{UnhookWinEvent, HWINEVENTHOOK},
    };

    let owner_thread = FOREGROUND_EVENT_HOOK_THREAD_ID.load(Ordering::Acquire);
    if owner_thread == 0 {
        return true;
    }
    if unsafe { GetCurrentThreadId() } != owner_thread {
        return false;
    }
    let raw = FOREGROUND_EVENT_HOOK.swap(0, Ordering::AcqRel);
    if raw != 0 {
        let _ = unsafe { UnhookWinEvent(HWINEVENTHOOK(raw as *mut core::ffi::c_void)) };
    }
    FOREGROUND_EVENT_HOOK_THREAD_ID.store(0, Ordering::Release);
    true
}

#[cfg(target_os = "windows")]
fn stop_foreground_tracking(app: &AppHandle) {
    if FOREGROUND_EVENT_HOOK.load(Ordering::Acquire) == 0 {
        return;
    }
    if unhook_foreground_tracking_on_owner_thread() {
        return;
    }
    // UnhookWinEvent 要求在安装钩子的线程执行；后台线程仅派发回主线程，不在错误线程消费句柄。
    let (done_tx, done_rx) = std::sync::mpsc::sync_channel::<()>(1);
    if app
        .run_on_main_thread(move || {
            let _ = unhook_foreground_tracking_on_owner_thread();
            let _ = done_tx.send(());
        })
        .is_ok()
    {
        let _ = done_rx.recv_timeout(Duration::from_millis(100));
    }
}

#[cfg(not(target_os = "windows"))]
fn stop_foreground_tracking(_app: &AppHandle) {}

#[cfg(target_os = "windows")]
fn recent_external_target() -> Option<PasteTargetIdentity> {
    let recent = RECENT_EXTERNAL_TARGET.get_or_init(PasteTarget::default);
    if let Some(identity) = foreground_window_handle().and_then(external_target_identity) {
        recent.refresh_if_newer(&identity);
    }
    recent.snapshot().filter(target_identity_is_current)
}

#[cfg(not(target_os = "windows"))]
fn recent_external_target() -> Option<PasteTargetIdentity> {
    None
}

struct CachedForegroundPasteTarget {
    snapshot: ForegroundPasteTargetSnapshot,
    pending_icon_path: Option<PathBuf>,
}

fn capture_foreground_paste_target_cached(use_recent: bool) -> Option<CachedForegroundPasteTarget> {
    #[cfg(target_os = "windows")]
    let identity = if use_recent {
        recent_external_target()?
    } else {
        external_target_identity(foreground_window_handle()?)?
    };
    #[cfg(not(target_os = "windows"))]
    let identity = {
        let _ = use_recent;
        recent_external_target()?
    };
    // 呼出面板仅查内存图标缓存，未命中时异步补发，避免磁盘/Shell 提取拖慢首帧。
    let (source_app, pending_icon_path) =
        source_app_identity_cached_for_process_id(identity.process_id);
    Some(CachedForegroundPasteTarget {
        snapshot: ForegroundPasteTargetSnapshot {
            source_app,
            elevated: process_id_is_elevated(identity.process_id).unwrap_or(true),
            identity,
        },
        pending_icon_path,
    })
}

fn update_visible_pinned_paste_target(app: &AppHandle) {
    if app.state::<CurrentWindowMode>().get() == WindowMode::Quick
        && app.state::<QuickPanelPinned>().0.load(Ordering::Relaxed)
        && !app.state::<OnboardingWindowActive>().get()
        && app.get_webview_window("main").is_some_and(|window| {
            matches!(window.is_visible(), Ok(true)) && matches!(window.is_minimized(), Ok(false))
        })
    {
        refresh_pinned_paste_target(app, &app.state::<PasteTarget>());
    }
}

fn refresh_pinned_paste_target(app: &AppHandle, target: &PasteTarget) {
    let Some(identity) = recent_external_target() else {
        return;
    };
    let same_window = |candidate: &PasteTargetIdentity| {
        candidate.window_handle == identity.window_handle
            && candidate.process_id == identity.process_id
    };
    let already_tracked = target.snapshot().as_ref().is_some_and(same_window);
    if !target.refresh_if_newer(&identity) || already_tracked {
        return;
    }
    let app = app.clone();
    let target = target.clone();
    let session_id = current_quick_panel_session_id(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let (source_app, source_app_icon) =
            paste_target_presentation(source_app_identity_for_process_id(identity.process_id));
        let elevated = process_id_is_elevated(identity.process_id).unwrap_or(true);
        let window_handle = identity.window_handle;
        let process_id = identity.process_id;
        let app_for_event = app.clone();
        let _ = app.run_on_main_thread(move || {
            // 较早启动的图标读取可能后完成，发事件前核对当前目标和面板会话。
            if !target.snapshot().is_some_and(|latest| {
                latest.window_handle == window_handle && latest.process_id == process_id
            }) || current_quick_panel_session_id(&app_for_event) != session_id
                || app_for_event.state::<CurrentWindowMode>().get() != WindowMode::Quick
            {
                return;
            }
            let _ = app_for_event.emit(
                PASTE_TARGET_EVENT,
                PasteTargetPayload {
                    session_id,
                    source_app,
                    source_app_icon,
                    elevated,
                },
            );
        });
    });
}

#[cfg(not(target_os = "windows"))]
fn window_is_elevated(_window_handle: isize) -> Option<bool> {
    Some(false)
}

#[cfg(target_os = "windows")]
fn ctrl_v_inputs() -> [windows::Win32::UI::Input::KeyboardAndMouse::INPUT; 4] {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP,
        VIRTUAL_KEY, VK_CONTROL, VK_V,
    };

    fn key_input(key: VIRTUAL_KEY, flags: KEYBD_EVENT_FLAGS) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: key,
                    dwFlags: flags,
                    ..Default::default()
                },
            },
        }
    }

    [
        key_input(VK_CONTROL, KEYBD_EVENT_FLAGS::default()),
        key_input(VK_V, KEYBD_EVENT_FLAGS::default()),
        key_input(VK_V, KEYEVENTF_KEYUP),
        key_input(VK_CONTROL, KEYEVENTF_KEYUP),
    ]
}

fn modifier_states_are_released(states: &[bool]) -> bool {
    states.iter().all(|pressed| !pressed)
}

fn ctrl_v_partial_cleanup_range(sent: u32) -> Option<(usize, usize)> {
    match sent {
        // Ctrl down 已进入输入流，只补 Ctrl up。
        1 | 3 => Some((3, 4)),
        // Ctrl down、V down 已进入输入流，按相反顺序补两次 key-up。
        2 => Some((2, 4)),
        _ => None,
    }
}

fn wait_for_target_activation_settle(activated_at: Instant) {
    let elapsed = activated_at.elapsed();
    if elapsed < TARGET_ACTIVATION_SETTLE_DELAY {
        thread::sleep(TARGET_ACTIVATION_SETTLE_DELAY - elapsed);
    }
}

fn helper_deadline_allows_injection(deadline_ms: u64, now_ms: u64) -> bool {
    deadline_ms > now_ms
}

fn elevated_helper_request_is_active(deadline_ms: u64, now_ms: u64, cancelled: bool) -> bool {
    !cancelled && helper_deadline_allows_injection(deadline_ms, now_ms)
}

fn try_acquire_elevated_helper_slot(busy: &AtomicBool) -> bool {
    busy.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_ok()
}

fn release_elevated_helper_slot(busy: &AtomicBool) {
    busy.store(false, Ordering::Release);
}

struct ElevatedHelperSlotGuard(&'static AtomicBool);

impl Drop for ElevatedHelperSlotGuard {
    fn drop(&mut self) {
        release_elevated_helper_slot(self.0);
    }
}

fn unix_time_millis() -> Option<u64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|duration| u64::try_from(duration.as_millis()).ok())
}

#[cfg(target_os = "windows")]
fn physical_modifier_states() -> [bool; 5] {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
    };

    [VK_MENU, VK_SHIFT, VK_CONTROL, VK_LWIN, VK_RWIN]
        .map(|key| unsafe { GetAsyncKeyState(key.0 as i32) } < 0)
}

#[cfg(target_os = "windows")]
fn allow_target_foreground(process_id: u32) {
    use windows::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow;

    if process_id != 0 {
        let _ = unsafe { AllowSetForegroundWindow(process_id) };
    }
}

#[cfg(not(target_os = "windows"))]
fn allow_target_foreground(_process_id: u32) {}

fn wait_for_modifiers_released_with<F, N>(
    timeout: Duration,
    deadline_ms: Option<u64>,
    mut modifiers_released: F,
    mut now_ms: N,
    sleep_step: Duration,
) -> bool
where
    F: FnMut() -> bool,
    N: FnMut() -> Option<u64>,
{
    let started = Instant::now();
    loop {
        if deadline_ms.is_some_and(|deadline| {
            now_ms().is_none_or(|now| !helper_deadline_allows_injection(deadline, now))
        }) {
            return false;
        }
        if modifiers_released() {
            return true;
        }
        if started.elapsed() >= timeout {
            return false;
        }
        if !sleep_step.is_zero() {
            thread::sleep(sleep_step);
        }
    }
}

#[cfg(target_os = "windows")]
fn wait_for_physical_modifiers_released_within(
    timeout: Duration,
    deadline_ms: Option<u64>,
) -> bool {
    wait_for_modifiers_released_with(
        timeout,
        deadline_ms,
        || modifier_states_are_released(&physical_modifier_states()),
        unix_time_millis,
        Duration::from_millis(10),
    )
}

#[cfg(target_os = "windows")]
fn wait_for_physical_modifiers_released(deadline_ms: Option<u64>) -> bool {
    wait_for_physical_modifiers_released_within(MODIFIER_RELEASE_TIMEOUT, deadline_ms)
}

#[cfg(target_os = "windows")]
fn target_identity_is_current(identity: &PasteTargetIdentity) -> bool {
    use windows::Win32::{Foundation::HWND, UI::WindowsAndMessaging::IsWindow};

    let target = HWND(identity.window_handle as *mut core::ffi::c_void);
    paste_target_matches_live_window(
        identity,
        unsafe { IsWindow(Some(target)) }
            .as_bool()
            .then(|| window_process_id(identity.window_handle))
            .flatten(),
    )
}

fn paste_target_matches_live_window(
    identity: &PasteTargetIdentity,
    live_process_id: Option<u32>,
) -> bool {
    identity.process_id != 0 && live_process_id == Some(identity.process_id)
}

fn elevated_focus_snapshot_matches_target(
    identity: &PasteTargetIdentity,
    focused_window_handle: isize,
    focused_root_window_handle: Option<isize>,
    focused_process_id: Option<u32>,
) -> bool {
    focused_window_handle != 0
        && focused_root_window_handle == Some(identity.window_handle)
        // Chromium/Electron 可把实际输入窗口放在协作进程中；捕获不到精确子窗口时，
        // 以仍属于原目标根窗口作为边界，避免把合法焦点误判为其他应用。
        && identity.focus_window_handle.is_none_or(|expected_focus| {
            focused_window_handle == expected_focus
                && focused_process_id == Some(identity.process_id)
        })
}

#[cfg(not(target_os = "windows"))]
fn target_identity_is_current(_identity: &PasteTargetIdentity) -> bool {
    false
}

fn foreground_matches_target(
    identity: &PasteTargetIdentity,
    foreground_root: Option<isize>,
    foreground_pid: Option<u32>,
) -> bool {
    foreground_root == Some(identity.window_handle) && foreground_pid == Some(identity.process_id)
}

#[cfg(target_os = "windows")]
fn target_is_foreground(identity: &PasteTargetIdentity) -> bool {
    let root = foreground_window_handle().and_then(root_window_handle);
    foreground_matches_target(identity, root, root.and_then(window_process_id))
}

#[cfg(target_os = "windows")]
fn restore_target_focus(identity: &PasteTargetIdentity) {
    use windows::Win32::{Foundation::HWND, UI::Input::KeyboardAndMouse::SetFocus};

    let Some(focus) = identity.focus_window_handle else {
        return;
    };
    if focus == identity.window_handle
        || !target_is_foreground(identity)
        || window_process_id(focus) != Some(identity.process_id)
        || root_window_handle(focus) != Some(identity.window_handle)
    {
        return;
    }
    let Some((thread_id, _)) = gui_thread_info_for_window(identity.window_handle) else {
        return;
    };
    if let Some(_attachment) = ThreadInputAttachment::new(thread_id) {
        let _ = unsafe { SetFocus(Some(HWND(focus as *mut core::ffi::c_void))) };
    }
}

#[cfg(target_os = "windows")]
fn elevated_focus_matches(identity: &PasteTargetIdentity) -> bool {
    let Some((_, info)) = gui_thread_info_for_window(identity.window_handle) else {
        return false;
    };
    let focused = if info.hwndFocus.0.is_null() {
        info.hwndActive
    } else {
        info.hwndFocus
    };
    let focus = focused.0 as isize;
    info.hwndActive.0 as isize == identity.window_handle
        && elevated_focus_snapshot_matches_target(
            identity,
            focus,
            root_window_handle(focus),
            window_process_id(focus),
        )
}

#[cfg(target_os = "windows")]
fn focus_target_and_send_ctrl_v(
    identity: &PasteTargetIdentity,
    deadline_ms: Option<u64>,
    mut clipboard_ready: impl FnMut() -> bool,
) -> Result<(), &'static str> {
    use windows::Win32::{
        Foundation::HWND,
        UI::{
            Input::KeyboardAndMouse::{SendInput, INPUT},
            WindowsAndMessaging::{
                BringWindowToTop, IsIconic, SetForegroundWindow, ShowWindow, SW_RESTORE,
            },
        },
    };

    if !target_identity_is_current(identity) {
        return Err("target_stale");
    }
    let target = HWND(identity.window_handle as *mut core::ffi::c_void);
    if unsafe { IsIconic(target) }.as_bool() {
        let _ = unsafe { ShowWindow(target, SW_RESTORE) };
    }

    let focused = if target_is_foreground(identity) {
        true
    } else {
        let _foreground_attachment = attach_to_foreground_thread();
        (0..FOREGROUND_ACTIVATION_ATTEMPTS).any(|_| {
            let _ = unsafe { BringWindowToTop(target) };
            let _ = unsafe { SetForegroundWindow(target) };
            if target_is_foreground(identity) {
                true
            } else {
                thread::sleep(FOREGROUND_ACTIVATION_RETRY_DELAY);
                false
            }
        })
    };
    if !focused {
        return Err("foreground_mismatch");
    }

    let activated_at = Instant::now();
    if !wait_for_physical_modifiers_released(deadline_ms) {
        return Err("modifier_timeout");
    }
    wait_for_target_activation_settle(activated_at);
    if !target_identity_is_current(identity) || !target_is_foreground(identity) {
        return Err("foreground_mismatch");
    }
    restore_target_focus(identity);
    if deadline_ms.is_some_and(|deadline| {
        unix_time_millis().is_none_or(|now| !helper_deadline_allows_injection(deadline, now))
            || !elevated_focus_matches(identity)
    }) {
        return Err("helper_request_expired_or_focus_changed");
    }
    if !clipboard_ready() {
        return Err("clipboard_changed");
    }
    if !target_is_foreground(identity) {
        return Err("foreground_mismatch");
    }
    if !modifier_states_are_released(&physical_modifier_states()) {
        if !wait_for_physical_modifiers_released_within(MODIFIER_RECHECK_TIMEOUT, deadline_ms) {
            return Err("modifiers_pressed");
        }
        if !target_identity_is_current(identity) || !target_is_foreground(identity) {
            return Err("foreground_mismatch");
        }
        if deadline_ms.is_some_and(|deadline| {
            unix_time_millis().is_none_or(|now| !helper_deadline_allows_injection(deadline, now))
                || !elevated_focus_matches(identity)
        }) {
            return Err("helper_request_expired_or_focus_changed");
        }
        if !clipboard_ready() {
            return Err("clipboard_changed");
        }
        if !modifier_states_are_released(&physical_modifier_states()) {
            return Err("modifiers_pressed");
        }
    }

    let inputs = ctrl_v_inputs();
    let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
    if let Some((start, end)) = ctrl_v_partial_cleanup_range(sent) {
        let cleanup = &inputs[start..end];
        let _ = unsafe { SendInput(cleanup, std::mem::size_of::<INPUT>() as i32) };
    }
    if sent == inputs.len() as u32 {
        Ok(())
    } else {
        Err("send_input_failed")
    }
}

fn clipboard_ready_after_write(
    written_sequence: Option<u64>,
    expected: &ClipboardSnapshot,
) -> bool {
    clipboard_ready_for_direct_paste(written_sequence, clipboard_sequence(), || {
        clipboard_matches_snapshot(expected)
    })
}

#[cfg(target_os = "windows")]
fn paste_into_window(
    identity: &PasteTargetIdentity,
    written_sequence: Option<u64>,
    expected: &ClipboardSnapshot,
) -> Result<(), &'static str> {
    focus_target_and_send_ctrl_v(identity, None, || {
        clipboard_ready_after_write(written_sequence, expected)
    })
}

#[cfg(not(target_os = "windows"))]
fn paste_into_window(
    _identity: &PasteTargetIdentity,
    _written_sequence: Option<u64>,
    _expected: &ClipboardSnapshot,
) -> Result<(), &'static str> {
    Err("platform_unsupported")
}

#[cfg(target_os = "windows")]
fn launch_elevated_paste_helper_blocking(
    identity: &PasteTargetIdentity,
    expected_clipboard_sequence: u64,
    cancelled: &AtomicBool,
) -> bool {
    use std::{ffi::OsStr, os::windows::ffi::OsStrExt};
    use windows::{
        core::PCWSTR,
        Win32::{
            Foundation::{CloseHandle, HWND, WAIT_OBJECT_0, WAIT_TIMEOUT},
            System::Threading::{
                GetExitCodeProcess, GetProcessId, TerminateProcess, WaitForSingleObject,
            },
            UI::{
                Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW},
                WindowsAndMessaging::SW_HIDE,
            },
        },
    };

    if cancelled.load(Ordering::Acquire)
        || !target_identity_is_current(identity)
        || !clipboard_sequence_matches(expected_clipboard_sequence, clipboard_sequence())
    {
        return false;
    }
    let deadline_ms = match unix_time_millis() {
        Some(now) => now.saturating_add(ELEVATED_HELPER_REQUEST_TTL_MS),
        None => return false,
    };
    let nonce = match elevated_request_nonce() {
        Some(nonce) => nonce,
        None => return false,
    };
    let request = ElevatedPasteRequest {
        window_handle: identity.window_handle,
        focus_window_handle: identity.focus_window_handle,
        process_id: identity.process_id,
        deadline_ms,
        nonce: nonce.clone(),
        clipboard_sequence: expected_clipboard_sequence,
    };
    // 管道必须先于 UAC helper 创建，且首实例标记阻止同名服务端抢占。
    let request_pipe = match create_elevated_request_pipe(&nonce) {
        Some(pipe) => pipe,
        None => return false,
    };
    let executable = match std::env::current_exe() {
        Ok(path) => path,
        Err(_) => return false,
    };
    let executable_wide: Vec<u16> = executable
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    let verb_wide: Vec<u16> = OsStr::new("runas").encode_wide().chain(Some(0)).collect();
    let parameters = format!(
        "{ELEVATED_HELPER_PROTOCOL_FLAG} {} {} {}",
        std::process::id(),
        request.deadline_ms,
        request.nonce
    );
    let parameters_wide: Vec<u16> = OsStr::new(&parameters)
        .encode_wide()
        .chain(Some(0))
        .collect();
    let mut execute = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS,
        hwnd: HWND::default(),
        lpVerb: PCWSTR(verb_wide.as_ptr()),
        lpFile: PCWSTR(executable_wide.as_ptr()),
        lpParameters: PCWSTR(parameters_wide.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };
    if unsafe { ShellExecuteExW(&mut execute) }.is_err() || execute.hProcess.is_invalid() {
        return false;
    }

    let request_still_valid = || {
        unix_time_millis().is_some_and(|now| {
            elevated_helper_request_is_active(
                request.deadline_ms,
                now,
                cancelled.load(Ordering::Acquire),
            )
        }) && target_identity_is_current(identity)
            && clipboard_sequence_matches(expected_clipboard_sequence, clipboard_sequence())
    };
    if !request_still_valid() {
        let _ = unsafe { TerminateProcess(execute.hProcess, 3) };
        let _ = unsafe { WaitForSingleObject(execute.hProcess, 2_000) };
        let _ = unsafe { CloseHandle(execute.hProcess) };
        return false;
    }

    let helper_process_id = unsafe { GetProcessId(execute.hProcess) };
    let authenticated = helper_process_id != 0
        && wait_for_elevated_helper_connection(
            &request_pipe,
            execute.hProcess,
            helper_process_id,
            request.deadline_ms,
            cancelled,
        )
        && request_still_valid()
        && write_elevated_request_to_pipe(&request_pipe, &request);
    if !authenticated {
        let _ = unsafe { TerminateProcess(execute.hProcess, 3) };
        let _ = unsafe { WaitForSingleObject(execute.hProcess, 2_000) };
        let _ = unsafe { CloseHandle(execute.hProcess) };
        return false;
    }

    let remaining_wait = unix_time_millis()
        .map(|now| {
            request
                .deadline_ms
                .saturating_sub(now)
                .saturating_add(2_000)
        })
        .unwrap_or_default()
        .min(u64::from(ELEVATED_HELPER_WAIT_TIMEOUT_MS)) as u32;
    let wait_result = unsafe { WaitForSingleObject(execute.hProcess, remaining_wait) };
    let completed = wait_result == WAIT_OBJECT_0;
    if wait_result == WAIT_TIMEOUT {
        let _ = unsafe { TerminateProcess(execute.hProcess, 3) };
        let _ = unsafe { WaitForSingleObject(execute.hProcess, 2_000) };
    }
    let mut exit_code = u32::MAX;
    let exit_code_read =
        completed && unsafe { GetExitCodeProcess(execute.hProcess, &mut exit_code) }.is_ok();
    let _ = unsafe { CloseHandle(execute.hProcess) };
    completed && exit_code_read && exit_code == 0
}

#[cfg(target_os = "windows")]
fn launch_elevated_paste_helper(
    identity: &PasteTargetIdentity,
    expected_clipboard_sequence: u64,
) -> bool {
    if !try_acquire_elevated_helper_slot(&ELEVATED_HELPER_BUSY) {
        return false;
    }
    let identity = identity.clone();
    let cancelled = Arc::new(AtomicBool::new(false));
    let worker_cancelled = Arc::clone(&cancelled);
    let result = run_with_timeout(
        Duration::from_millis(ELEVATED_HELPER_WAIT_TIMEOUT_MS as u64),
        move || {
            let _slot = ElevatedHelperSlotGuard(&ELEVATED_HELPER_BUSY);
            launch_elevated_paste_helper_blocking(
                &identity,
                expected_clipboard_sequence,
                &worker_cancelled,
            )
        },
    );
    if result.is_none() {
        cancelled.store(true, Ordering::Release);
    }
    result.unwrap_or(false)
}

#[cfg(not(target_os = "windows"))]
fn launch_elevated_paste_helper(
    _identity: &PasteTargetIdentity,
    _expected_clipboard_sequence: u64,
) -> bool {
    false
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct ElevatedPasteRequest {
    window_handle: isize,
    focus_window_handle: Option<isize>,
    process_id: u32,
    deadline_ms: u64,
    nonce: String,
    clipboard_sequence: u64,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct ElevatedHelperInvocation {
    parent_process_id: u32,
    deadline_ms: u64,
    nonce: String,
}

fn valid_request_nonce(value: &str) -> bool {
    value.len() == 32 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

#[cfg(target_os = "windows")]
fn elevated_request_nonce() -> Option<String> {
    use windows::Win32::Security::Cryptography::{
        BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG,
    };

    let mut bytes = [0_u8; 16];
    let status = unsafe { BCryptGenRandom(None, &mut bytes, BCRYPT_USE_SYSTEM_PREFERRED_RNG) };
    (status.0 >= 0).then(|| bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn elevated_pipe_name(nonce: &str) -> Option<String> {
    valid_request_nonce(nonce).then(|| format!(r"\\.\pipe\{ELEVATED_PIPE_NAMESPACE}.{nonce}"))
}

fn elevated_request_message(request: &ElevatedPasteRequest) -> String {
    format!(
        "{}\n{}\n{}\n{}\n{}\n{}\n",
        request.window_handle,
        request.focus_window_handle.unwrap_or_default(),
        request.process_id,
        request.deadline_ms,
        request.clipboard_sequence,
        request.nonce
    )
}

fn parse_elevated_request_message(value: &str) -> Option<ElevatedPasteRequest> {
    if value.len() > ELEVATED_REQUEST_MAX_BYTES {
        return None;
    }
    let lines = value.lines().collect::<Vec<_>>();
    if lines.len() != 6 || !valid_request_nonce(lines[5]) {
        return None;
    }
    let focus_window_handle = lines[1].parse::<isize>().ok()?;
    let request = ElevatedPasteRequest {
        window_handle: lines[0].parse().ok()?,
        focus_window_handle: (focus_window_handle != 0).then_some(focus_window_handle),
        process_id: lines[2].parse().ok()?,
        deadline_ms: lines[3].parse().ok()?,
        clipboard_sequence: lines[4].parse().ok()?,
        nonce: lines[5].into(),
    };
    (request.window_handle != 0
        && request.process_id != 0
        && request.deadline_ms != 0
        && request.clipboard_sequence != 0)
        .then_some(request)
}

fn elevated_helper_client_is_trusted(client_process_id: u32, launched_process_id: u32) -> bool {
    launched_process_id != 0 && client_process_id == launched_process_id
}

fn elevated_helper_server_is_trusted(
    server_process_id: u32,
    expected_parent_process_id: u32,
    current_process_id: u32,
    server_elevated: Option<bool>,
    same_executable: bool,
) -> bool {
    server_process_id != 0
        && server_process_id == expected_parent_process_id
        && server_process_id != current_process_id
        && server_elevated == Some(false)
        && same_executable
}

#[cfg(target_os = "windows")]
struct OwnedWindowsHandle(windows::Win32::Foundation::HANDLE);

#[cfg(target_os = "windows")]
impl Drop for OwnedWindowsHandle {
    fn drop(&mut self) {
        use windows::Win32::Foundation::CloseHandle;
        let _ = unsafe { CloseHandle(self.0) };
    }
}

#[cfg(target_os = "windows")]
fn process_uses_current_executable(process_id: u32) -> bool {
    fn normalized(path: PathBuf) -> Option<String> {
        let path = fs::canonicalize(path).ok()?;
        let value = path.to_string_lossy().replace('/', "\\");
        Some(value.strip_prefix(r"\\?\").unwrap_or(&value).to_lowercase())
    }

    let Some(process_path) = process_image_path(process_id).and_then(normalized) else {
        return false;
    };
    std::env::current_exe()
        .ok()
        .and_then(normalized)
        .is_some_and(|current_path| current_path == process_path)
}

#[cfg(target_os = "windows")]
fn create_elevated_request_pipe(nonce: &str) -> Option<OwnedWindowsHandle> {
    use std::{ffi::OsStr, os::windows::ffi::OsStrExt};
    use windows::{
        core::PCWSTR,
        Win32::{
            Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_OUTBOUND},
            System::Pipes::{
                CreateNamedPipeW, PIPE_NOWAIT, PIPE_READMODE_MESSAGE, PIPE_REJECT_REMOTE_CLIENTS,
                PIPE_TYPE_MESSAGE,
            },
        },
    };

    let pipe_name = elevated_pipe_name(nonce)?;
    let pipe_name_wide = OsStr::new(&pipe_name)
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    let handle = unsafe {
        CreateNamedPipeW(
            PCWSTR(pipe_name_wide.as_ptr()),
            PIPE_ACCESS_OUTBOUND | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_TYPE_MESSAGE | PIPE_READMODE_MESSAGE | PIPE_NOWAIT | PIPE_REJECT_REMOTE_CLIENTS,
            1,
            ELEVATED_PIPE_BUFFER_BYTES,
            0,
            ELEVATED_HELPER_WAIT_TIMEOUT_MS,
            None,
        )
    };
    (!handle.is_invalid()).then_some(OwnedWindowsHandle(handle))
}

#[cfg(target_os = "windows")]
fn wait_for_elevated_helper_connection(
    pipe: &OwnedWindowsHandle,
    helper_process: windows::Win32::Foundation::HANDLE,
    helper_process_id: u32,
    deadline_ms: u64,
    cancelled: &AtomicBool,
) -> bool {
    use windows::{
        core::HRESULT,
        Win32::{
            Foundation::{ERROR_PIPE_CONNECTED, ERROR_PIPE_LISTENING, WAIT_OBJECT_0},
            System::{
                Pipes::{ConnectNamedPipe, DisconnectNamedPipe, GetNamedPipeClientProcessId},
                Threading::WaitForSingleObject,
            },
        },
    };

    let started = Instant::now();
    loop {
        if started.elapsed() >= Duration::from_millis(u64::from(ELEVATED_HELPER_WAIT_TIMEOUT_MS))
            || unix_time_millis().is_none_or(|now| {
                !elevated_helper_request_is_active(
                    deadline_ms,
                    now,
                    cancelled.load(Ordering::Acquire),
                )
            })
            || unsafe { WaitForSingleObject(helper_process, 0) } == WAIT_OBJECT_0
        {
            return false;
        }

        match unsafe { ConnectNamedPipe(pipe.0, None) } {
            Ok(()) => {}
            Err(error) if error.code() == HRESULT::from_win32(ERROR_PIPE_CONNECTED.0) => {
                let mut client_process_id = 0_u32;
                let authenticated =
                    unsafe { GetNamedPipeClientProcessId(pipe.0, &mut client_process_id) }.is_ok()
                        && elevated_helper_client_is_trusted(client_process_id, helper_process_id);
                if authenticated {
                    return true;
                }
                let _ = unsafe { DisconnectNamedPipe(pipe.0) };
            }
            Err(error) if error.code() == HRESULT::from_win32(ERROR_PIPE_LISTENING.0) => {}
            Err(_) => return false,
        }
        thread::sleep(Duration::from_millis(10));
    }
}

#[cfg(target_os = "windows")]
fn write_elevated_request_to_pipe(
    pipe: &OwnedWindowsHandle,
    request: &ElevatedPasteRequest,
) -> bool {
    use windows::Win32::Storage::FileSystem::WriteFile;

    let message = elevated_request_message(request);
    if message.len() > ELEVATED_REQUEST_MAX_BYTES {
        return false;
    }
    let mut written = 0_u32;
    unsafe { WriteFile(pipe.0, Some(message.as_bytes()), Some(&mut written), None) }.is_ok()
        && written as usize == message.len()
}

#[cfg(target_os = "windows")]
fn read_authenticated_elevated_request(
    invocation: &ElevatedHelperInvocation,
) -> Option<ElevatedPasteRequest> {
    use std::{ffi::OsStr, os::windows::ffi::OsStrExt};
    use windows::{
        core::PCWSTR,
        Win32::{
            Foundation::GENERIC_READ,
            Storage::FileSystem::{
                CreateFileW, ReadFile, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_NONE, OPEN_EXISTING,
                SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT,
            },
            System::Pipes::{GetNamedPipeServerProcessId, WaitNamedPipeW},
        },
    };

    let now_ms = unix_time_millis()?;
    let remaining_ms = invocation.deadline_ms.checked_sub(now_ms)?;
    if remaining_ms == 0 {
        return None;
    }
    let pipe_name = elevated_pipe_name(&invocation.nonce)?;
    let pipe_name_wide = OsStr::new(&pipe_name)
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    if !unsafe {
        WaitNamedPipeW(
            PCWSTR(pipe_name_wide.as_ptr()),
            remaining_ms.min(u64::from(ELEVATED_HELPER_WAIT_TIMEOUT_MS)) as u32,
        )
    }
    .as_bool()
    {
        return None;
    }
    let pipe = OwnedWindowsHandle(
        unsafe {
            CreateFileW(
                PCWSTR(pipe_name_wide.as_ptr()),
                GENERIC_READ.0,
                FILE_SHARE_NONE,
                None,
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION,
                None,
            )
        }
        .ok()?,
    );

    let mut server_process_id = 0_u32;
    unsafe { GetNamedPipeServerProcessId(pipe.0, &mut server_process_id) }.ok()?;
    if !elevated_helper_server_is_trusted(
        server_process_id,
        invocation.parent_process_id,
        std::process::id(),
        process_id_is_elevated(server_process_id),
        process_uses_current_executable(server_process_id),
    ) {
        return None;
    }

    let mut bytes = [0_u8; ELEVATED_REQUEST_MAX_BYTES];
    let mut read = 0_u32;
    unsafe { ReadFile(pipe.0, Some(&mut bytes), Some(&mut read), None) }.ok()?;
    let message = std::str::from_utf8(&bytes[..read as usize]).ok()?;
    let request = parse_elevated_request_message(message)?;
    (request.nonce == invocation.nonce && request.deadline_ms == invocation.deadline_ms)
        .then_some(request)
}

#[cfg(target_os = "windows")]
fn parse_elevated_helper_arguments(
    arguments: &[String],
) -> Option<Result<ElevatedHelperInvocation, ()>> {
    if arguments.first().map(String::as_str) != Some(ELEVATED_HELPER_PROTOCOL_FLAG) {
        return None;
    }
    if arguments.len() != 4 {
        return Some(Err(()));
    }

    Some((|| {
        let invocation = ElevatedHelperInvocation {
            parent_process_id: arguments[1].parse().map_err(|_| ())?,
            deadline_ms: arguments[2].parse().map_err(|_| ())?,
            nonce: arguments[3].clone(),
        };
        (invocation.parent_process_id != 0
            && invocation.deadline_ms != 0
            && valid_request_nonce(&invocation.nonce))
        .then_some(invocation)
        .ok_or(())
    })())
}

#[cfg(target_os = "windows")]
fn maybe_run_elevated_paste_helper() -> Option<i32> {
    let arguments = std::env::args().skip(1).collect::<Vec<_>>();
    let invocation = match parse_elevated_helper_arguments(&arguments)? {
        Ok(invocation) => invocation,
        Err(()) => return Some(2),
    };
    let now_ms = match unix_time_millis() {
        Some(now) => now,
        None => return Some(2),
    };
    if current_process_is_elevated() != Some(true)
        || !helper_deadline_allows_injection(invocation.deadline_ms, now_ms)
    {
        return Some(2);
    }
    let request = match read_authenticated_elevated_request(&invocation) {
        Some(request) => request,
        None => return Some(2),
    };
    let identity = PasteTargetIdentity {
        window_handle: request.window_handle,
        focus_window_handle: request.focus_window_handle,
        process_id: request.process_id,
        captured_at: Instant::now(),
    };

    let allowed = window_is_elevated(request.window_handle) == Some(true)
        && target_identity_is_current(&identity)
        && clipboard_sequence_matches(request.clipboard_sequence, clipboard_sequence())
        && helper_deadline_allows_injection(
            request.deadline_ms,
            unix_time_millis().unwrap_or(u64::MAX),
        );
    Some(
        if allowed
            && focus_target_and_send_ctrl_v(&identity, Some(request.deadline_ms), || {
                clipboard_sequence_matches(request.clipboard_sequence, clipboard_sequence())
            })
            .is_ok()
        {
            0
        } else {
            2
        },
    )
}

#[cfg(not(target_os = "windows"))]
fn maybe_run_elevated_paste_helper() -> Option<i32> {
    None
}

#[cfg(target_os = "windows")]
fn clipboard_sequence() -> Option<u64> {
    clipboard_win::raw::seq_num().map(|value| value.get() as u64)
}

#[cfg(not(target_os = "windows"))]
fn clipboard_sequence() -> Option<u64> {
    None
}

fn clipboard_sequence_matches(expected: u64, observed: Option<u64>) -> bool {
    expected != 0 && observed == Some(expected)
}

fn clipboard_ready_for_direct_paste(
    written: Option<u64>,
    observed: Option<u64>,
    verify_changed_content: impl FnOnce() -> Option<bool>,
) -> bool {
    written == observed || verify_changed_content() != Some(false)
}

fn clipboard_read_matches<T>(
    result: Result<T, ClipboardError>,
    matches: impl FnOnce(T) -> bool,
) -> Option<bool> {
    match result {
        Ok(value) => Some(matches(value)),
        Err(ClipboardError::ContentNotAvailable | ClipboardError::ConversionFailure) => Some(false),
        Err(_) => None,
    }
}

fn clipboard_matches_snapshot(expected: &ClipboardSnapshot) -> Option<bool> {
    match expected {
        ClipboardSnapshot::Text(expected) => {
            let mut clipboard = Clipboard::new().ok()?;
            clipboard_read_matches(clipboard.get_text(), |actual| actual == *expected)
        }
        ClipboardSnapshot::Package(expected) => {
            match clipboard_formats::read_format_package_for_verification() {
                clipboard_formats::PackageReadOutcome::Captured {
                    package: actual, ..
                }
                | clipboard_formats::PackageReadOutcome::Ignored {
                    package: actual, ..
                }
                | clipboard_formats::PackageReadOutcome::Suppressed {
                    package: actual, ..
                } => Some(clipboard_formats::package_matches_requested(
                    expected, &actual,
                )),
                clipboard_formats::PackageReadOutcome::Retryable => None,
            }
        }
        ClipboardSnapshot::Image {
            width,
            height,
            bytes,
            ..
        } => {
            let mut clipboard = Clipboard::new().ok()?;
            clipboard_read_matches(clipboard.get_image(), |actual| {
                actual.width == *width
                    && actual.height == *height
                    && actual.bytes.as_ref() == bytes.as_slice()
            })
        }
    }
}

fn verified_elevated_clipboard_sequence(expected: &ClipboardSnapshot) -> Option<u64> {
    let _access = clipboard_write_access().ok()?;
    let before = clipboard_sequence()?;
    (clipboard_matches_snapshot(expected) == Some(true)
        && clipboard_sequence_matches(before, clipboard_sequence()))
    .then_some(before)
}

fn retry_clipboard_write<T, E>(
    mut write: impl FnMut() -> Result<T, E>,
    should_retry: impl Fn(&E) -> bool,
) -> Result<T, E> {
    for _ in 1..CLIPBOARD_WRITE_ATTEMPTS {
        match write() {
            Err(error) if should_retry(&error) => thread::sleep(CLIPBOARD_WRITE_RETRY_DELAY),
            result => return result,
        }
    }
    write()
}

fn write_internal_clipboard(
    internal_writes: &InternalClipboardWrites,
    snapshot: &ClipboardSnapshot,
    write: impl FnOnce() -> Result<Option<u64>, String>,
) -> Result<Option<u64>, String> {
    let signature = internal_writes.begin(snapshot);
    match write() {
        Ok(sequence) => {
            internal_writes.commit(signature, sequence);
            Ok(sequence)
        }
        Err(error) => {
            internal_writes.cancel(signature);
            Err(error)
        }
    }
}

#[cfg(target_os = "windows")]
static CLIPBOARD_MONITOR_HWND: AtomicIsize = AtomicIsize::new(0);
#[cfg(target_os = "windows")]
static CLIPBOARD_MONITOR_THREAD_ID: AtomicU32 = AtomicU32::new(0);
#[cfg(target_os = "windows")]
static CLIPBOARD_MONITOR_EXITED: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
const WM_QUICKPASTE_CLIPBOARD_RECHECK: u32 = 0x8000 + 1;
#[cfg(target_os = "windows")]
const WM_QUICKPASTE_MONITOR_SHUTDOWN: u32 = 0x8000 + 2;
#[cfg(target_os = "windows")]
const CLIPBOARD_RETRY_TIMER_ID: usize = 1;
const PBT_APMRESUMESUSPEND_EVENT: usize = 0x0007;
const PBT_APMRESUMEAUTOMATIC_EVENT: usize = 0x0012;

fn power_broadcast_triggers_clipboard_recheck(wparam: usize) -> bool {
    matches!(
        wparam,
        PBT_APMRESUMESUSPEND_EVENT | PBT_APMRESUMEAUTOMATIC_EVENT
    )
}

fn end_session_should_prepare_shutdown(wparam: usize) -> bool {
    wparam != 0
}

fn format_clipboard_exhaustion_warning(
    reason: &str,
    outcome: ClipboardExhaustionOutcome,
    failed_format: Option<&str>,
    owner_process: Option<&str>,
) -> String {
    let mut message = format!(
        "剪贴板读取重试耗尽: reason={reason}; outcome={}",
        outcome.as_str()
    );
    if let Some(format) = failed_format.filter(|value| !value.is_empty()) {
        message.push_str(&format!("; format={format}"));
    }
    if let Some(owner) = owner_process
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        message.push_str(&format!("; owner={owner}"));
    }
    message
}

fn clipboard_monitor_next_timer_ms(delay: Option<Duration>) -> Option<u32> {
    delay.map(|duration| duration.as_millis().clamp(10, 60_000) as u32)
}

#[cfg(target_os = "windows")]
fn nudge_clipboard_monitor() {
    use windows::Win32::{
        Foundation::{HWND, LPARAM, WPARAM},
        UI::WindowsAndMessaging::PostMessageW,
    };

    let raw = CLIPBOARD_MONITOR_HWND.load(Ordering::Acquire);
    if raw != 0 {
        let _ = unsafe {
            PostMessageW(
                Some(HWND(raw as *mut core::ffi::c_void)),
                WM_QUICKPASTE_CLIPBOARD_RECHECK,
                WPARAM(0),
                LPARAM(0),
            )
        };
    }
}

#[cfg(not(target_os = "windows"))]
fn nudge_clipboard_monitor() {}

#[cfg(target_os = "windows")]
fn stop_clipboard_monitor() {
    use windows::Win32::{
        Foundation::{HWND, LPARAM, WPARAM},
        System::{DataExchange::RemoveClipboardFormatListener, Threading::GetCurrentThreadId},
        UI::WindowsAndMessaging::{KillTimer, PostMessageW},
    };

    let raw = CLIPBOARD_MONITOR_HWND.load(Ordering::Acquire);
    if raw == 0 {
        return;
    }
    let hwnd = HWND(raw as *mut core::ffi::c_void);
    let on_monitor_thread =
        CLIPBOARD_MONITOR_THREAD_ID.load(Ordering::Acquire) == unsafe { GetCurrentThreadId() };
    if on_monitor_thread {
        let _ = unsafe { KillTimer(Some(hwnd), CLIPBOARD_RETRY_TIMER_ID) };
        let _ = unsafe { RemoveClipboardFormatListener(hwnd) };
    }
    let _ = unsafe {
        PostMessageW(
            Some(hwnd),
            WM_QUICKPASTE_MONITOR_SHUTDOWN,
            WPARAM(0),
            LPARAM(0),
        )
    };
    if on_monitor_thread {
        // 在 WM_ENDSESSION 等回调内由监听线程自身调用时不可阻塞等待自身消息循环。
        return;
    }
    let deadline = Instant::now() + Duration::from_millis(200);
    while !CLIPBOARD_MONITOR_EXITED.load(Ordering::Acquire) && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(5));
    }
}

#[cfg(not(target_os = "windows"))]
fn stop_clipboard_monitor() {}

struct ClipboardMonitorProcessor {
    app: AppHandle,
    control: CaptureControl,
    exclusions: CaptureExclusions,
    internal_writes: InternalClipboardWrites,
    metrics: AcceptanceMetricsState,
    clipboard: Clipboard,
    last_sequence: Option<u64>,
    backoff: Option<ClipboardReadBackoff>,
    last_signature: Option<u64>,
    warning_throttle: diagnostics::WarningThrottle,
}

impl ClipboardMonitorProcessor {
    fn new(
        app: AppHandle,
        control: CaptureControl,
        exclusions: CaptureExclusions,
        internal_writes: InternalClipboardWrites,
        metrics: AcceptanceMetricsState,
        clipboard: Clipboard,
    ) -> Self {
        Self {
            app,
            control,
            exclusions,
            internal_writes,
            metrics,
            clipboard,
            last_sequence: None,
            backoff: None,
            last_signature: None,
            warning_throttle: diagnostics::WarningThrottle::default(),
        }
    }

    fn process_pending(&mut self) -> Option<Duration> {
        let Ok(access) = CLIPBOARD_ACCESS.try_lock() else {
            return Some(Duration::from_millis(40));
        };
        let sequence = clipboard_sequence();
        if sequence.is_some()
            && self
                .backoff
                .as_ref()
                .is_some_and(|state| state.sequence != sequence)
            && self
                .backoff
                .take()
                .is_some_and(|state| state.sequence.is_some())
        {
            let _ = self
                .metrics
                .record_capture_terminal(metrics::CaptureTerminalOutcome::RetryExhausted);
        }
        let sequence_is_committed = sequence.is_some() && sequence == self.last_sequence;
        let now = Instant::now();
        if sequence_is_committed {
            drop(access);
            return None;
        }
        if let Some(state) = self
            .backoff
            .as_ref()
            .filter(|state| state.is_waiting(sequence, now))
        {
            let delay = state.remaining_delay(now);
            drop(access);
            return Some(delay);
        }

        let previous_backoff = self.backoff.take();
        let fallback_sequence = previous_backoff
            .as_ref()
            .and_then(|state| state.file_fallback_sequence(sequence));
        let outcome = retry_clipboard_snapshot_read_with_delays(
            &CLIPBOARD_READ_RETRY_DELAYS,
            |last_attempt| {
                read_clipboard_snapshot(
                    &mut self.clipboard,
                    if last_attempt {
                        fallback_sequence
                    } else {
                        None
                    },
                )
            },
        );
        if let Some(candidate) = monitor_omission_candidate(&outcome) {
            log::debug!(
                "剪贴板变更仅包含无法捕获的格式: sequence={:?}, omitted={:?}",
                candidate.sequence,
                candidate.package.omitted_formats
            );
        }
        self.last_sequence = committed_clipboard_sequence(self.last_sequence, &outcome);

        match outcome {
            ClipboardReadOutcome::Captured {
                snapshot,
                sequence: stable_sequence,
            } => {
                let signature = snapshot_signature(&snapshot);
                let internal_write = self.internal_writes.consume(stable_sequence, signature);
                drop(access);
                if internal_write {
                    let outcome =
                        captured_snapshot_terminal_outcome(true, true, false, false, true, None);
                    let _ = self.metrics.record_capture_terminal(outcome);
                    self.last_signature = Some(signature);
                } else {
                    let should_capture =
                        should_capture_snapshot(stable_sequence, self.last_signature, signature);
                    if !should_capture {
                        let outcome = captured_snapshot_terminal_outcome(
                            false, false, false, false, true, None,
                        );
                        let _ = self.metrics.record_capture_terminal(outcome);
                    } else {
                        let mut capture_enabled = false;
                        let mut event_delivered = false;
                        let paused = self.control.0.load(Ordering::Relaxed);
                        if paused {
                            let outcome = captured_snapshot_terminal_outcome(
                                false, true, true, false, true, None,
                            );
                            let _ = self.metrics.record_capture_terminal(outcome);
                        } else {
                            let source_app = choose_clipboard_source(
                                clipboard_owner_source_app(),
                                foreground_source_app,
                            );
                            let is_excluded = source_app
                                .as_ref()
                                .is_some_and(|source| self.exclusions.contains(&source.name));
                            if is_excluded {
                                let outcome = captured_snapshot_terminal_outcome(
                                    false, true, false, true, true, None,
                                );
                                let _ = self.metrics.record_capture_terminal(outcome);
                            } else {
                                capture_enabled = true;
                                let snapshot = image_capture::promote_file_image(
                                    snapshot,
                                    source_app
                                        .as_ref()
                                        .map_or("", |source| source.name.as_str()),
                                );
                                if let Some(payload) = snapshot_payload(snapshot, source_app) {
                                    match self.app.emit(CLIPBOARD_EVENT, payload) {
                                        Ok(()) => event_delivered = true,
                                        Err(error) => {
                                            log::warn!("无法发送剪贴板捕获事件: {error}")
                                        }
                                    }
                                    let outcome = captured_snapshot_terminal_outcome(
                                        false,
                                        true,
                                        false,
                                        false,
                                        true,
                                        Some(event_delivered),
                                    );
                                    let _ = self.metrics.record_capture_terminal(outcome);
                                } else {
                                    let outcome = captured_snapshot_terminal_outcome(
                                        false, true, false, false, false, None,
                                    );
                                    let _ = self.metrics.record_capture_terminal(outcome);
                                }
                            }
                        }
                        self.last_signature = committed_capture_signature(
                            self.last_signature,
                            signature,
                            capture_enabled,
                            event_delivered,
                        );
                    }
                }
            }
            ClipboardReadOutcome::Ignored { sequence, .. } => {
                self.internal_writes.take_observed(sequence);
                drop(access);
                let _ = self
                    .metrics
                    .record_capture_terminal(metrics::CaptureTerminalOutcome::Unsupported);
            }
            ClipboardReadOutcome::Exhausted => {
                let observed = clipboard_sequence();
                drop(access);
                let now = Instant::now();
                let reason = diagnostics::last_clipboard_failure();
                let resolution =
                    resolve_clipboard_exhaustion(previous_backoff, sequence, observed, reason, now);
                self.backoff = resolution.next_backoff;
                if let Some(retired) = resolution.retired_sequence {
                    self.last_sequence = Some(retired);
                }
                if resolution.record_retry_exhausted {
                    let _ = self
                        .metrics
                        .record_capture_terminal(metrics::CaptureTerminalOutcome::RetryExhausted);
                }
                if resolution
                    .outcome
                    .should_log(&mut self.warning_throttle, now)
                {
                    let failed_format = diagnostics::last_clipboard_failure_format();
                    let owner_process = clipboard_owner_process_name();
                    log::warn!(
                        "{}",
                        format_clipboard_exhaustion_warning(
                            reason,
                            resolution.outcome,
                            failed_format,
                            owner_process.as_deref(),
                        )
                    );
                }
            }
        }

        if let Some(state) = self.backoff.as_ref() {
            return Some(state.remaining_delay(Instant::now()));
        }
        let latest = clipboard_sequence();
        if latest.is_some() && latest != self.last_sequence {
            return Some(Duration::from_millis(20));
        }
        None
    }
}

fn run_polling_clipboard_monitor(mut processor: ClipboardMonitorProcessor) {
    loop {
        let next = processor.process_pending();
        thread::sleep(
            next.unwrap_or(CLIPBOARD_POLL_INTERVAL)
                .min(CLIPBOARD_POLL_INTERVAL),
        );
    }
}

#[cfg(any(test, target_os = "windows"))]
struct MonitorWindowState<T> {
    processor: std::cell::RefCell<T>,
    recheck_pending: std::cell::Cell<bool>,
}

#[cfg(any(test, target_os = "windows"))]
impl<T> MonitorWindowState<T> {
    fn new(processor: T) -> Self {
        Self {
            processor: std::cell::RefCell::new(processor),
            recheck_pending: std::cell::Cell::new(false),
        }
    }
}

#[cfg(any(test, target_os = "windows"))]
fn drive_monitor_reentrant_trigger<T>(
    state: &MonitorWindowState<T>,
    mut run_once: impl FnMut(&mut T) -> bool,
) {
    let Ok(mut processor) = state.processor.try_borrow_mut() else {
        // wndproc 同步重入时仅置位待复查标志，绝不构造重叠 &mut 引用。
        state.recheck_pending.set(true);
        return;
    };
    loop {
        state.recheck_pending.set(false);
        if !run_once(&mut processor) {
            state.recheck_pending.set(false);
            break;
        }
        if !state.recheck_pending.replace(false) {
            break;
        }
    }
}

#[cfg(target_os = "windows")]
struct ClipboardMonitorWindowContext {
    monitor: MonitorWindowState<ClipboardMonitorProcessor>,
    app: AppHandle,
}

#[cfg(target_os = "windows")]
fn run_windows_event_driven_clipboard_monitor(
    processor: Box<ClipboardMonitorProcessor>,
) -> Result<(), Box<ClipboardMonitorProcessor>> {
    use windows::{
        core::w,
        Win32::{
            Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM},
            System::{
                DataExchange::{AddClipboardFormatListener, RemoveClipboardFormatListener},
                LibraryLoader::GetModuleHandleW,
                Threading::GetCurrentThreadId,
            },
            UI::WindowsAndMessaging::{
                CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW,
                GetWindowLongPtrW, IsWindow, KillTimer, PostQuitMessage, RegisterClassExW,
                SetTimer, SetWindowLongPtrW, TranslateMessage, GWLP_USERDATA, MSG, WINDOW_STYLE,
                WM_CLIPBOARDUPDATE, WM_DESTROY, WM_ENDSESSION, WM_POWERBROADCAST, WM_TIMER,
                WNDCLASSEXW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
            },
        },
    };

    unsafe fn trigger_monitor(hwnd: HWND, state: &MonitorWindowState<ClipboardMonitorProcessor>) {
        drive_monitor_reentrant_trigger(state, |processor| {
            if !IsWindow(Some(hwnd)).as_bool() || GetWindowLongPtrW(hwnd, GWLP_USERDATA) == 0 {
                return false;
            }
            let _ = KillTimer(Some(hwnd), CLIPBOARD_RETRY_TIMER_ID);
            let next_delay = clipboard_monitor_next_timer_ms(processor.process_pending());
            if !IsWindow(Some(hwnd)).as_bool() || GetWindowLongPtrW(hwnd, GWLP_USERDATA) == 0 {
                return false;
            }
            if let Some(delay_ms) = next_delay {
                let _ = SetTimer(Some(hwnd), CLIPBOARD_RETRY_TIMER_ID, delay_ms, None);
            }
            true
        });
    }

    unsafe extern "system" fn clipboard_monitor_wndproc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        let user_data =
            GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const ClipboardMonitorWindowContext;
        match msg {
            WM_CLIPBOARDUPDATE | WM_QUICKPASTE_CLIPBOARD_RECHECK => {
                if let Some(context) = user_data.as_ref() {
                    trigger_monitor(hwnd, &context.monitor);
                }
                LRESULT(0)
            }
            WM_TIMER if wparam.0 == CLIPBOARD_RETRY_TIMER_ID => {
                if let Some(context) = user_data.as_ref() {
                    trigger_monitor(hwnd, &context.monitor);
                }
                LRESULT(0)
            }
            WM_POWERBROADCAST if power_broadcast_triggers_clipboard_recheck(wparam.0) => {
                if let Some(context) = user_data.as_ref() {
                    trigger_monitor(hwnd, &context.monitor);
                }
                LRESULT(0)
            }
            WM_ENDSESSION if end_session_should_prepare_shutdown(wparam.0) => {
                if let Some(context) = user_data.as_ref() {
                    log::info!("QuickPaste exit: reason=windows-endsession; code=0");
                    prepare_app_shutdown(&context.app);
                }
                LRESULT(0)
            }
            WM_QUICKPASTE_MONITOR_SHUTDOWN => {
                let _ = DestroyWindow(hwnd);
                LRESULT(0)
            }
            WM_DESTROY => {
                let _ = KillTimer(Some(hwnd), CLIPBOARD_RETRY_TIMER_ID);
                let _ = RemoveClipboardFormatListener(hwnd);
                SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
                CLIPBOARD_MONITOR_HWND.store(0, Ordering::Release);
                PostQuitMessage(0);
                LRESULT(0)
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    let class_name = w!("QuickPasteClipboardMonitorWindow");
    let hinstance = unsafe { GetModuleHandleW(None) }
        .map(|module| HINSTANCE(module.0))
        .unwrap_or_default();
    let window_class = WNDCLASSEXW {
        cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
        lpfnWndProc: Some(clipboard_monitor_wndproc),
        hInstance: hinstance,
        lpszClassName: class_name,
        ..Default::default()
    };
    let _ = unsafe { RegisterClassExW(&window_class) };
    // 使用隐藏顶层工具窗口而非 HWND_MESSAGE，以同时接收 WM_CLIPBOARDUPDATE、WM_POWERBROADCAST 与 WM_ENDSESSION。
    let Ok(hwnd) = (unsafe {
        CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            class_name,
            w!("QuickPaste Clipboard Monitor"),
            WINDOW_STYLE(0),
            0,
            0,
            0,
            0,
            None,
            None,
            Some(hinstance),
            None,
        )
    }) else {
        return Err(processor);
    };
    if unsafe { AddClipboardFormatListener(hwnd) }.is_err() {
        let _ = unsafe { DestroyWindow(hwnd) };
        return Err(processor);
    }

    let app_handle = processor.app.clone();
    let boxed_ptr = Box::into_raw(Box::new(ClipboardMonitorWindowContext {
        monitor: MonitorWindowState::new(*processor),
        app: app_handle,
    }));
    unsafe {
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, boxed_ptr as isize);
    }
    CLIPBOARD_MONITOR_THREAD_ID.store(unsafe { GetCurrentThreadId() }, Ordering::Release);
    CLIPBOARD_MONITOR_EXITED.store(false, Ordering::Release);
    CLIPBOARD_MONITOR_HWND.store(hwnd.0 as isize, Ordering::Release);

    // 启动即做一次基线扫描，后续完全由 WM_CLIPBOARDUPDATE / 休眠唤醒 / 退避单次定时器驱动。
    unsafe {
        if let Some(context) = (boxed_ptr as *const ClipboardMonitorWindowContext).as_ref() {
            trigger_monitor(hwnd, &context.monitor);
        }
    }

    let mut message = MSG::default();
    while unsafe { GetMessageW(&mut message, None, 0, 0) }.0 > 0 {
        unsafe {
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }

    CLIPBOARD_MONITOR_HWND.store(0, Ordering::Release);
    CLIPBOARD_MONITOR_THREAD_ID.store(0, Ordering::Release);
    unsafe {
        // 即使 GetMessageW 异常退出或收到外部 WM_QUIT，也必须先注销并销毁窗口、清空 GWLP_USERDATA，再释放堆状态。
        if IsWindow(Some(hwnd)).as_bool() {
            let _ = KillTimer(Some(hwnd), CLIPBOARD_RETRY_TIMER_ID);
            let _ = RemoveClipboardFormatListener(hwnd);
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
            let _ = DestroyWindow(hwnd);
        }
    }
    drop(unsafe { Box::from_raw(boxed_ptr) });
    CLIPBOARD_MONITOR_EXITED.store(true, Ordering::Release);
    Ok(())
}

fn start_clipboard_monitor(
    app: AppHandle,
    control: CaptureControl,
    exclusions: CaptureExclusions,
    health: CaptureHealth,
    internal_writes: InternalClipboardWrites,
    metrics: AcceptanceMetricsState,
) {
    let _ = thread::Builder::new()
        .name("quickpaste-clipboard-monitor".to_owned())
        .spawn(move || {
            let clipboard = match retry_with_delay(
                CLIPBOARD_INITIALIZATION_ATTEMPTS,
                CLIPBOARD_INITIALIZATION_RETRY_DELAY,
                || match Clipboard::new() {
                    Ok(clipboard) => Some(clipboard),
                    Err(error) => {
                        log::warn!("系统剪贴板初始化失败，将有限重试: {error}");
                        None
                    }
                },
            ) {
                Some(clipboard) => clipboard,
                None => {
                    health.finish(false);
                    let _ = app.emit(CAPTURE_AVAILABILITY_EVENT, health.snapshot());
                    log::error!("多次尝试后仍无法初始化系统剪贴板监听");
                    return;
                }
            };
            health.finish(true);
            let _ = app.emit(CAPTURE_AVAILABILITY_EVENT, health.snapshot());
            let processor = ClipboardMonitorProcessor::new(
                app,
                control,
                exclusions,
                internal_writes,
                metrics,
                clipboard,
            );
            #[cfg(target_os = "windows")]
            {
                if let Err(fallback_processor) =
                    run_windows_event_driven_clipboard_monitor(Box::new(processor))
                {
                    log::warn!("无法注册 Windows 剪贴板格式监听器，降级为轮询模式");
                    run_polling_clipboard_monitor(*fallback_processor);
                }
            }
            #[cfg(not(target_os = "windows"))]
            run_polling_clipboard_monitor(processor);
        });
}

#[tauri::command]
fn set_capture_paused(
    paused: bool,
    app: AppHandle,
    control: State<'_, CaptureControl>,
    menu_item: State<'_, CaptureMenuItem>,
) {
    control.0.store(paused, Ordering::Relaxed);
    menu_item.update(paused);
    let _ = app.emit(CAPTURE_STATE_EVENT, CaptureStatePayload { paused });
}

#[tauri::command]
fn get_capture_availability(health: State<'_, CaptureHealth>) -> CaptureAvailabilityPayload {
    health.snapshot()
}

#[tauri::command]
fn set_capture_exclusions(apps: Vec<String>, exclusions: State<'_, CaptureExclusions>) {
    exclusions.replace(apps);
}

#[tauri::command]
fn set_elevated_paste_enabled(enabled: bool, state: State<'_, ElevatedPasteEnabled>) {
    state.0.store(enabled, Ordering::Relaxed);
}

#[tauri::command]
fn set_global_shortcut(
    shortcut: String,
    app: AppHandle,
    current: State<'_, CurrentGlobalShortcut>,
) -> Result<(), String> {
    parse_configured_shortcut(&shortcut)?;
    let previous = current.get();
    let manager = app.global_shortcut();

    let plan = shortcut_update_plan(
        &previous,
        &shortcut,
        manager.is_registered(previous.as_str()),
    );
    if plan == ShortcutUpdatePlan::AlreadyRegistered {
        return Ok(());
    }

    let mut next_registered = false;
    for step in shortcut_update_steps(plan) {
        match step {
            ShortcutUpdateStep::RegisterNext => {
                // Windows 允许不同组合同时注册：先保住旧快捷键，再切换到新快捷键。
                manager
                    .register(shortcut.as_str())
                    .map_err(|error| error.to_string())?;
                next_registered = true;
            }
            ShortcutUpdateStep::UnregisterPrevious => {
                if let Err(error) = manager.unregister(previous.as_str()) {
                    if next_registered {
                        let _ = manager.unregister(shortcut.as_str());
                    }
                    return Err(error.to_string());
                }
            }
            ShortcutUpdateStep::CommitNext => current.replace(shortcut.clone()),
        }
    }
    Ok(())
}

#[tauri::command]
fn get_launch_at_startup(app: AppHandle) -> Result<bool, String> {
    app.autolaunch()
        .is_enabled()
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn set_launch_at_startup(enabled: bool, app: AppHandle) -> Result<(), String> {
    if enabled {
        app.autolaunch().enable()
    } else {
        app.autolaunch().disable()
    }
    .map_err(|error| error.to_string())
}

#[cfg(target_os = "windows")]
#[tauri::command]
fn set_screen_capture_protection(enabled: bool, app: AppHandle) -> Result<(), String> {
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE, WDA_NONE,
    };

    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "找不到主窗口".to_owned())?;
    let window_handle = window.hwnd().map_err(|error| error.to_string())?;
    let affinity = if enabled {
        WDA_EXCLUDEFROMCAPTURE
    } else {
        WDA_NONE
    };
    unsafe { SetWindowDisplayAffinity(window_handle, affinity) }.map_err(|error| error.to_string())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn set_screen_capture_protection(_enabled: bool, _app: AppHandle) -> Result<(), String> {
    Ok(())
}

fn present_main_window(app: &AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "找不到主窗口".to_owned())?;
    if window.is_minimized().map_err(|error| error.to_string())? {
        window.unminimize().map_err(|error| error.to_string())?;
    }
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())?;
    Ok(())
}

fn present_onboarding_window(app: &AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "找不到主窗口".to_owned())?;
    if let Err(error) = window.center() {
        log::warn!("首次引导窗口居中失败，将继续显示当前窗口: {error}");
    }
    present_main_window(app)
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
enum TrayLibrarySection {
    All,
    Settings,
}

fn open_library_from_tray(app: &AppHandle, notify: impl FnOnce() -> tauri::Result<()>) {
    let result = if app.state::<OnboardingWindowActive>().get() {
        present_onboarding_window(app)
    } else {
        enter_library_mode(app)
            .and_then(|()| present_main_window(app))
            .and_then(|()| notify().map_err(|error| error.to_string()))
    };
    if let Err(error) = result {
        log::warn!("无法从托盘打开完整窗口: {error}");
    }
}

fn current_quick_panel_session_id(app: &AppHandle) -> u64 {
    app.try_state::<CurrentQuickPanelSession>()
        .map(|session| session.current())
        .unwrap_or_default()
}

fn clear_paste_target_and_notify(app: &AppHandle, target: &PasteTarget) {
    target.clear();
    let session_id = current_quick_panel_session_id(app);
    let _ = app.emit(PASTE_TARGET_EVENT, cleared_paste_target_payload(session_id));
}

fn set_tray_status(app: &AppHandle, text: &str) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(text));
    }
}

fn activate_quick_panel_from_foreground(
    app: &AppHandle,
    sample_started_at: Option<Instant>,
    from_tray: bool,
) {
    set_tray_status(app, TRAY_TOOLTIP);
    if app
        .try_state::<OnboardingWindowActive>()
        .is_some_and(|active| active.get())
    {
        if let Err(error) = present_onboarding_window(app) {
            log::warn!("无法重新显示首次引导: {error}");
        }
        return;
    }

    let (visible, minimized) = app
        .get_webview_window("main")
        .map(|window| {
            (
                window.is_visible().unwrap_or(false),
                // 状态未知时按“可能已最小化”处理，避免误把窗口隐藏。
                window.is_minimized().unwrap_or(true),
            )
        })
        .unwrap_or((false, false));
    let mode = app.state::<CurrentWindowMode>().get();
    let paste_target = app.state::<PasteTarget>();
    if should_toggle_quick_panel_on_hotkey(mode, visible, minimized) {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.hide();
        }
        clear_paste_target_and_notify(app, &paste_target);
        return;
    }

    let cached_target = capture_foreground_paste_target_cached(from_tray);
    let target_identity = cached_target
        .as_ref()
        .map(|cached| cached.snapshot.identity.clone());
    let (source_app, elevated, pending_icon_path) = match cached_target {
        Some(cached) => {
            paste_target.clear();
            paste_target.refresh_if_newer(&cached.snapshot.identity);
            (
                cached.snapshot.source_app,
                cached.snapshot.elevated,
                cached.pending_icon_path,
            )
        }
        None => {
            paste_target.clear();
            (None, false, None)
        }
    };
    // 呼出面板时顺带核对剪贴板序列号，弥补 RDP 等极端环境下可能丢失的剪贴板事件。
    nudge_clipboard_monitor();
    let Some(session_id) = show_quick_panel(
        app,
        target_identity.clone(),
        source_app.clone(),
        elevated,
        sample_started_at,
    ) else {
        return;
    };
    if let (Some(identity), Some(icon_path)) = (target_identity, pending_icon_path) {
        let (label, _) = paste_target_presentation(source_app);
        if !label.is_empty() {
            let app_handle = app.clone();
            let target = paste_target.inner().clone();
            let window_handle = identity.window_handle;
            let process_id = identity.process_id;
            tauri::async_runtime::spawn_blocking(move || {
                #[cfg(target_os = "windows")]
                let icon = app_icon_for_executable(&icon_path);
                #[cfg(not(target_os = "windows"))]
                let icon: Option<String> = {
                    let _ = icon_path;
                    None
                };
                if icon.is_none() {
                    return;
                }
                let app_for_event = app_handle.clone();
                let _ = app_handle.run_on_main_thread(move || {
                    if !target.snapshot().is_some_and(|latest| {
                        latest.window_handle == window_handle && latest.process_id == process_id
                    }) || current_quick_panel_session_id(&app_for_event) != session_id
                        || app_for_event.state::<CurrentWindowMode>().get() != WindowMode::Quick
                    {
                        return;
                    }
                    let _ = app_for_event.emit(
                        PASTE_TARGET_EVENT,
                        PasteTargetPayload {
                            session_id,
                            source_app: label,
                            source_app_icon: icon,
                            elevated,
                        },
                    );
                });
            });
        }
    }
}

fn show_quick_panel(
    app: &AppHandle,
    target_identity: Option<PasteTargetIdentity>,
    source_app: Option<SourceAppIdentity>,
    elevated: bool,
    sample_started_at: Option<Instant>,
) -> Option<u64> {
    // 鼠标坐标也在抢焦点前快照；跨进程 caret 读取失败时不会产生二次跳动。
    let pointer = app
        .cursor_position()
        .ok()
        .map(|cursor| ScreenPoint::new(cursor.x.round() as i32, cursor.y.round() as i32));
    let caret = target_identity.as_ref().and_then(|identity| {
        text_caret_rect_for_window(identity.window_handle, identity.process_id)
    });
    let monitor_hint = caret.and_then(|_| {
        target_identity
            .as_ref()
            .and_then(|identity| window_center_point(identity.window_handle))
    });
    let anchor = choose_popup_anchor(caret, pointer);
    if let Err(error) = set_window_mode_internal(app, WindowMode::Quick, anchor, monitor_hint) {
        log::warn!("无法定位快捷面板: {error}");
        return None;
    }
    let session_id = app
        .try_state::<CurrentQuickPanelSession>()
        .map(|session| session.begin())
        .unwrap_or_default();
    if let Some(started_at) = sample_started_at {
        if let Some(metrics) = app.try_state::<AcceptanceMetricsState>() {
            let _ = metrics.start_quick_panel_session(session_id, started_at);
        }
    }
    let (source_app, source_app_icon) = paste_target_presentation(source_app);
    let _ = app.emit(
        PASTE_TARGET_EVENT,
        PasteTargetPayload {
            session_id,
            source_app: source_app.clone(),
            source_app_icon: source_app_icon.clone(),
            elevated,
        },
    );
    let _ = app.emit(
        QUICK_PANEL_INVOKED_EVENT,
        QuickPanelInvocationPayload {
            session_id,
            source_app,
            source_app_icon,
            elevated,
        },
    );
    if let Err(error) = present_main_window(app) {
        log::warn!("无法显示快捷面板: {error}");
    }
    Some(session_id)
}

pub(crate) fn request_app_quit(app: &AppHandle) {
    let requested = app.state::<QuitRequested>();
    let request_id = next_quit_request_id();
    if !mark_quit_requested(&requested.0, request_id) {
        return;
    }
    let _ = app.emit(QUIT_REQUESTED_EVENT, serde_json::json!({}));
    let fallback_app = app.clone();
    let fallback_requested = requested.0.clone();
    thread::spawn(move || {
        thread::sleep(QUIT_FALLBACK_TIMEOUT);
        if take_pending_quit(&fallback_requested, request_id) {
            log::info!("QuickPaste exit: reason=quit-timeout; code=0");
            prepare_app_shutdown(&fallback_app);
            fallback_app.exit(0);
        }
    });
}

#[tauri::command]
fn exit_app(app: AppHandle) {
    log::info!("QuickPaste exit: reason=user; code=0");
    prepare_app_shutdown(&app);
    app.exit(0);
}

fn prepare_app_shutdown(app: &AppHandle) {
    static SHUTDOWN_PREPARED: AtomicBool = AtomicBool::new(false);
    if SHUTDOWN_PREPARED
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }
    stop_foreground_tracking(app);
    stop_clipboard_monitor();
    flush_acceptance_metrics(app);
    if let Some(history_state) = app.try_state::<HistoryRuntimeState>() {
        if let Ok(mut runtime) = history_state.runtime.lock() {
            if let Err(error) = runtime.prepare_clean_shutdown() {
                log::warn!("退出前无法写入历史干净关闭标记: {error}");
            }
        }
    }
}

pub(crate) fn launch_update_installer_with_clean_shutdown<F>(
    app: &AppHandle,
    launch: F,
) -> Result<(), String>
where
    F: FnOnce() -> Result<(), String>,
{
    let launch_result = if let Some(history_state) = app.try_state::<HistoryRuntimeState>() {
        if let Ok(mut runtime) = history_state.runtime.lock() {
            // 持有历史运行时锁期间先落盘 clean_shutdown 并截断 WAL，避免静默安装器提前强杀导致快启失效。
            if let Err(error) = runtime.flush_clean_shutdown_marker() {
                log::warn!("更新安装前无法写入历史干净关闭标记: {error}");
            }
            let result = launch();
            if result.is_ok() {
                runtime.close_after_clean_shutdown();
            } else if let Err(error) = runtime.clear_clean_shutdown_marker() {
                log::warn!("更新安装启动失败后无法恢复干净关闭标记: {error}");
            }
            result
        } else {
            launch()
        }
    } else {
        launch()
    };
    if launch_result.is_ok() {
        log::info!("QuickPaste exit: reason=update-install; code=0");
        prepare_app_shutdown(app);
    }
    launch_result
}

fn flush_acceptance_metrics(app: &AppHandle) {
    if app
        .try_state::<AcceptanceMetricsState>()
        .is_some_and(|metrics| !metrics.flush_now())
    {
        log::warn!("退出前无法刷新验收指标");
    }
}

#[tauri::command]
fn cancel_app_quit(requested: State<'_, QuitRequested>) {
    cancel_quit_request(&requested.0);
}

fn clipboard_write_access() -> Result<std::sync::MutexGuard<'static, ()>, String> {
    CLIPBOARD_ACCESS
        .lock()
        .map_err(|_| "无法访问系统剪贴板，请重试".into())
}

fn paste_operation_access() -> Result<std::sync::MutexGuard<'static, ()>, String> {
    PASTE_OPERATION
        .lock()
        .map_err(|_| "粘贴操作锁不可用，请重试".into())
}

#[tauri::command]
async fn write_clipboard_text(
    text: String,
    internal_writes: State<'_, InternalClipboardWrites>,
) -> Result<(), String> {
    let internal_writes = internal_writes.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _access = clipboard_write_access()?;
        let expected = ClipboardSnapshot::Text(text.clone());
        write_internal_clipboard(&internal_writes, &expected, || {
            write_text_to_clipboard(&text)
        })
        .map(|_| ())
    })
    .await
    .map_err(|_| "文本复制后台任务异常结束".to_owned())?
}

fn write_text_to_clipboard(text: &str) -> Result<Option<u64>, String> {
    #[cfg(target_os = "windows")]
    {
        clipboard_formats::write_plain_text_internal(text)
    }
    #[cfg(not(target_os = "windows"))]
    {
        retry_clipboard_write(
            || Clipboard::new().and_then(|mut clipboard| clipboard.set_text(text)),
            |error| {
                clipboard_error_is_retryable(error)
                    || matches!(error, ClipboardError::Unknown { .. })
            },
        )
        .map_err(|error| error.to_string())?;
        Ok(clipboard_sequence())
    }
}

#[tauri::command]
async fn write_clipboard_image(
    data_url: String,
    internal_writes: State<'_, InternalClipboardWrites>,
) -> Result<(), String> {
    let internal_writes = internal_writes.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let decoded = decode_clipboard_image_with_png(&data_url)?;
        #[cfg(target_os = "windows")]
        let dibv5 = clipboard_formats::build_dibv5_from_rgba(
            decoded.width,
            decoded.height,
            &decoded.rgba_bytes,
        )
        .ok_or_else(|| "无法构造剪贴板 DIBV5 图片数据".to_owned())?;
        let png_bytes = decoded.png_bytes;
        let expected = ClipboardSnapshot::Image {
            width: decoded.width,
            height: decoded.height,
            bytes: decoded.rgba_bytes,
            png_bytes: None,
            omitted_formats: Vec::new(),
        };
        let _access = clipboard_write_access()?;
        write_internal_clipboard(&internal_writes, &expected, || {
            #[cfg(target_os = "windows")]
            {
                clipboard_formats::write_image_package(&png_bytes, &dibv5)
            }
            #[cfg(not(target_os = "windows"))]
            {
                let _ = &png_bytes;
                write_expected_image_fallback(&expected)
            }
        })
        .map(|_| ())
    })
    .await
    .map_err(|_| "图片复制后台任务异常结束".to_owned())?
}

#[tauri::command]
async fn write_clipboard_formats(
    plain_text: String,
    html: Option<String>,
    rtf_base64: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let package = clipboard_formats::prepare_format_package(
            &plain_text,
            html.as_deref(),
            rtf_base64.as_deref(),
        )?;
        copy_format_package(&package)
    })
    .await
    .map_err(|_| "富文本复制后台任务异常结束".to_owned())?
}

#[tauri::command]
async fn write_clipboard_files(paths: Vec<String>) -> Result<(), String> {
    let package = clipboard_formats::prepare_file_package(&paths)?;
    tauri::async_runtime::spawn_blocking(move || {
        check_file_copy_sources(&paths)?;
        copy_format_package(&package)
    })
    .await
    .map_err(|_| "文件复制后台任务异常结束".to_owned())?
}

fn check_file_copy_sources(paths: &[String]) -> Result<(), String> {
    paths
        .iter()
        .try_for_each(|path| check_local_file_copy_source(Path::new(path)))
}

#[cfg(target_os = "windows")]
fn check_local_file_copy_source(path: &Path) -> Result<(), String> {
    use std::{
        os::windows::fs::MetadataExt,
        path::{Component, Prefix},
    };
    use windows::{
        core::PCWSTR,
        Win32::Storage::FileSystem::{GetDriveTypeW, FILE_ATTRIBUTE_REPARSE_POINT},
    };

    let mut components = path.components();
    let Some(Component::Prefix(prefix)) = components.next() else {
        return Ok(());
    };
    let Prefix::Disk(letter) = prefix.kind() else {
        return Ok(());
    };
    let root = [u16::from(letter), b':' as u16, b'\\' as u16, 0];
    // UNC、映射网络盘和未知盘符不做探测。检查逐级止于重解析点，以免访问其目标。
    match unsafe { GetDriveTypeW(PCWSTR(root.as_ptr())) } {
        0 | 4 => return Ok(()), // DRIVE_UNKNOWN / DRIVE_REMOTE
        1 => return Err(FILE_COPY_SOURCE_MISSING.into()), // DRIVE_NO_ROOT_DIR
        _ => {}
    }
    let mut current = PathBuf::from(format!("{}:\\", char::from(letter)));
    for part in components {
        match part {
            Component::ParentDir => {
                current.pop();
            }
            Component::Normal(name) => {
                current.push(name);
                let metadata = fs::symlink_metadata(&current)
                    .map_err(|_| FILE_COPY_SOURCE_MISSING.to_owned())?;
                if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
                    return Ok(());
                }
            }
            _ => {}
        }
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn check_local_file_copy_source(_path: &Path) -> Result<(), String> {
    Ok(())
}

fn copy_format_package(package: &clipboard_formats::FormatPackage) -> Result<(), String> {
    let _access = clipboard_write_access()?;
    clipboard_formats::write_format_package(package).map(|_| ())
}

struct DecodedClipboardImage {
    width: usize,
    height: usize,
    png_bytes: Vec<u8>,
    rgba_bytes: Vec<u8>,
}

fn decode_clipboard_png_bytes(png: &[u8]) -> Result<(usize, usize, Vec<u8>), String> {
    if png.is_empty() || png.len() > clipboard_formats::MAX_CLIPBOARD_IMAGE_SOURCE_BYTES {
        return Err("剪贴板 PNG 超过 64 MiB 限制".to_owned());
    }
    let mut reader = ImageReader::with_format(Cursor::new(png), ImageFormat::Png);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(clipboard_formats::MAX_CLIPBOARD_IMAGE_DIMENSION as u32);
    limits.max_image_height = Some(clipboard_formats::MAX_CLIPBOARD_IMAGE_DIMENSION as u32);
    limits.max_alloc = Some(clipboard_formats::MAX_CLIPBOARD_IMAGE_SOURCE_BYTES as u64);
    reader.limits(limits);
    let image = reader
        .decode()
        .map_err(|_| "剪贴板 PNG 无效或超过安全尺寸".to_owned())?
        .to_rgba8();
    let (width, height) = image.dimensions();
    if !clipboard_formats::clipboard_rgba_layout_is_safe(
        width as usize,
        height as usize,
        image.as_raw().len(),
    ) {
        return Err("剪贴板图片解码后超过 64 MiB、40 MP 或 8192 像素边界".to_owned());
    }
    Ok((width as usize, height as usize, image.into_raw()))
}

fn decode_clipboard_image_with_png(data_url: &str) -> Result<DecodedClipboardImage, String> {
    const PNG_DATA_URL_PREFIX: &str = "data:image/png;base64,";
    let encoded = if data_url.starts_with("data:") {
        data_url
            .strip_prefix(PNG_DATA_URL_PREFIX)
            .ok_or_else(|| "剪贴板图片必须是 PNG data URL".to_owned())?
    } else {
        data_url
    };
    let max_encoded = clipboard_formats::MAX_CLIPBOARD_IMAGE_SOURCE_BYTES
        .div_ceil(3)
        .saturating_mul(4);
    if encoded.is_empty() || encoded.len() > max_encoded {
        return Err("剪贴板 PNG 超过 64 MiB 限制".to_owned());
    }
    let png_bytes = STANDARD
        .decode(encoded)
        .map_err(|error| error.to_string())?;
    let (width, height, rgba_bytes) = decode_clipboard_png_bytes(&png_bytes)?;
    Ok(DecodedClipboardImage {
        width,
        height,
        png_bytes,
        rgba_bytes,
    })
}

#[cfg(test)]
fn decode_clipboard_image(data_url: &str) -> Result<ImageData<'static>, String> {
    let decoded = decode_clipboard_image_with_png(data_url)?;
    Ok(ImageData {
        width: decoded.width,
        height: decoded.height,
        bytes: Cow::Owned(decoded.rgba_bytes),
    })
}

#[cfg(not(target_os = "windows"))]
fn write_expected_image_fallback(expected: &ClipboardSnapshot) -> Result<Option<u64>, String> {
    let ClipboardSnapshot::Image {
        width,
        height,
        bytes,
        ..
    } = expected
    else {
        return Err("图片剪贴板状态无效".to_owned());
    };
    retry_clipboard_write(
        || {
            Clipboard::new().and_then(|mut clipboard| {
                clipboard.set_image(ImageData {
                    width: *width,
                    height: *height,
                    bytes: Cow::Borrowed(bytes.as_slice()),
                })
            })
        },
        |error| {
            clipboard_error_is_retryable(error) || matches!(error, ClipboardError::Unknown { .. })
        },
    )
    .map_err(|error| error.to_string())?;
    Ok(clipboard_sequence())
}

const HISTORY_RUNTIME_UNAVAILABLE: &str = "历史运行时暂时不可用";
const HISTORY_RUNTIME_WORKER_FAILED: &str = "历史后台操作异常结束";

#[derive(Clone)]
struct HistoryDataDirectory(PathBuf);

#[derive(Clone)]
struct HistoryRuntimeState {
    runtime: Arc<Mutex<history::HistoryRuntime>>,
    maintenance_started: Arc<AtomicBool>,
}

impl HistoryRuntimeState {
    fn new(runtime: history::HistoryRuntime) -> Self {
        Self {
            runtime: Arc::new(Mutex::new(runtime)),
            maintenance_started: Arc::new(AtomicBool::new(false)),
        }
    }

    fn try_start_maintenance_with<F>(&self, start: F) -> Result<bool, String>
    where
        F: FnOnce(Weak<Mutex<history::HistoryRuntime>>) -> Result<(), String>,
    {
        if self
            .maintenance_started
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return Ok(false);
        }
        if let Err(error) = start(Arc::downgrade(&self.runtime)) {
            self.maintenance_started.store(false, Ordering::Release);
            return Err(error);
        }
        Ok(true)
    }

    #[cfg(test)]
    fn shares_runtime_with(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.runtime, &other.runtime)
    }
}

fn resolve_history_data_directory(
    acceptance_profile: Option<&Path>,
    executable_path: &Path,
) -> Result<PathBuf, String> {
    if let Some(profile) = acceptance_profile {
        return Ok(profile.to_path_buf());
    }
    let executable_directory = executable_path
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .ok_or_else(|| "无法确定程序所在目录".to_owned())?;
    Ok(executable_directory.join("data"))
}

fn initialize_history_runtime(data_directory: PathBuf) -> Result<HistoryRuntimeState, String> {
    fs::create_dir_all(&data_directory)
        .map_err(|_| "无法在程序目录创建数据文件夹，请确认 QuickPaste 所在目录可写".to_owned())?;
    history::HistoryRuntime::open(data_directory).map(HistoryRuntimeState::new)
}

fn spawn_history_runtime_initialization(
    data_directory: PathBuf,
) -> Result<thread::JoinHandle<Result<HistoryRuntimeState, String>>, String> {
    thread::Builder::new()
        .name("quickpaste-history-init".to_owned())
        .spawn(move || initialize_history_runtime(data_directory))
        .map_err(|_| "无法启动历史初始化线程".to_owned())
}

fn execute_history_operation<T, F>(state: HistoryRuntimeState, operation: F) -> Result<T, String>
where
    F: FnOnce(&mut history::HistoryRuntime) -> Result<T, String>,
{
    let mut runtime = state
        .runtime
        .lock()
        .map_err(|_| HISTORY_RUNTIME_UNAVAILABLE.to_owned())?;
    operation(&mut runtime)
}

async fn run_history_operation<T, F>(state: HistoryRuntimeState, operation: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&mut history::HistoryRuntime) -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || execute_history_operation(state, operation))
        .await
        .map_err(|_| HISTORY_RUNTIME_WORKER_FAILED.to_owned())?
}

const STARTUP_BACKGROUND_BUSY_RETRIES: usize = 3;
const STARTUP_BACKGROUND_BUSY_RETRY_DELAY: Duration = Duration::from_millis(500);

fn run_startup_background_verification(runtime: &Weak<Mutex<history::HistoryRuntime>>) {
    thread::sleep(history::STARTUP_BACKGROUND_VERIFY_DELAY);
    for step in [
        history::BackgroundVerifyStep::QuickCheck,
        history::BackgroundVerifyStep::ForeignKeys,
        history::BackgroundVerifyStep::FtsIntegrity,
    ] {
        let mut busy_attempts = 0usize;
        loop {
            let Some(runtime) = runtime.upgrade() else {
                return;
            };
            let outcome = {
                let Ok(mut runtime) = runtime.lock() else {
                    return;
                };
                if !runtime.needs_background_verification() {
                    return;
                }
                runtime.run_background_verification_step(step)
            };
            match outcome {
                history::BackgroundVerifyOutcome::Passed => {
                    thread::sleep(Duration::from_millis(50));
                    break;
                }
                history::BackgroundVerifyOutcome::NotNeeded => return,
                history::BackgroundVerifyOutcome::RetryBusy => {
                    busy_attempts += 1;
                    if busy_attempts > STARTUP_BACKGROUND_BUSY_RETRIES {
                        log::warn!(
                            "后台历史数据库完整性巡检因短暂锁竞争延后 ({step:?})，下次启动将走完整校验"
                        );
                        return;
                    }
                    thread::sleep(STARTUP_BACKGROUND_BUSY_RETRY_DELAY);
                }
                history::BackgroundVerifyOutcome::Failed(error) => {
                    log::error!(
                        "后台历史数据库完整性巡检失败 ({step:?})，已切入只读错误保护态: {error}"
                    );
                    return;
                }
            }
        }
    }
}

fn history_maintenance_loop(runtime: Weak<Mutex<history::HistoryRuntime>>) {
    run_startup_background_verification(&runtime);
    loop {
        thread::sleep(history::HISTORY_MAINTENANCE_INTERVAL);
        let Some(runtime) = runtime.upgrade() else {
            return;
        };
        let Ok(mut runtime) = runtime.lock() else {
            log::warn!("历史维护因运行时不可用而停止");
            return;
        };
        if runtime.purge_expired().is_err() {
            log::warn!("历史恢复暂存清理将在下一维护周期重试");
        }
        if let Err(error) = runtime.maybe_merge_fts_index() {
            log::warn!("后台 FTS5 增量合并失败，将在后续周期重试: {error}");
        }
        if let Err(error) = runtime.maybe_checkpoint_wal_passive() {
            log::warn!("后台 WAL 被动检查点失败，将在后续周期重试: {error}");
        }
    }
}

fn start_history_maintenance(state: &HistoryRuntimeState) -> Result<(), String> {
    state
        .try_start_maintenance_with(|runtime| {
            thread::Builder::new()
                .name("quickpaste-history-maintenance".to_owned())
                .spawn(move || history_maintenance_loop(runtime))
                .map(|_| ())
                .map_err(|_| "无法启动历史维护线程".to_owned())
        })
        .map(|_| ())
}

#[tauri::command]
async fn load_clipboard_history(
    history_state: State<'_, HistoryRuntimeState>,
) -> Result<Vec<history::HistoryItem>, String> {
    run_history_operation(history_state.inner().clone(), |runtime| {
        runtime.with_connection(|connection| history::load_history(connection))
    })
    .await
}

#[tauri::command]
async fn apply_history_mutation(
    upserts: Vec<history::HistoryItem>,
    delete_ids: Vec<String>,
    policy: history::CapacityPolicy,
    history_state: State<'_, HistoryRuntimeState>,
) -> Result<history::HistoryMutationResult, String> {
    let state = history_state.inner().clone();
    let has_heavy_binary_payload = upserts
        .iter()
        .any(|item| item.payload_loaded && (item.image_url.is_some() || item.rtf_base64.is_some()));
    if !has_heavy_binary_payload {
        return run_history_operation(state, move |runtime| {
            runtime.apply_mutation(history::HistoryMutation {
                upserts,
                delete_ids,
                policy,
            })
        })
        .await;
    }
    run_history_operation(state.clone(), |runtime| runtime.ensure_writable()).await?;
    // 大图缩略图生成与 RTF Base64 解码在锁外执行，避免阻塞并发查询与剪贴板读取。
    let prepared = tauri::async_runtime::spawn_blocking(move || {
        history::prepare_history_mutation(history::HistoryMutation {
            upserts,
            delete_ids,
            policy,
        })
    })
    .await
    .map_err(|_| HISTORY_RUNTIME_WORKER_FAILED.to_owned())??;
    run_history_operation(state, move |runtime| {
        runtime.apply_prepared_mutation(prepared)
    })
    .await
}

#[tauri::command]
async fn query_clipboard_history(
    query: history::HistoryQuery,
    history_state: State<'_, HistoryRuntimeState>,
) -> Result<history::HistoryPage, String> {
    run_history_operation(history_state.inner().clone(), move |runtime| {
        runtime.query_history(query)
    })
    .await
}

#[tauri::command]
async fn list_pending_ocr_images(
    query: history::PendingOcrQuery,
    history_state: State<'_, HistoryRuntimeState>,
) -> Result<history::PendingOcrPage, String> {
    run_history_operation(history_state.inner().clone(), move |runtime| {
        runtime.with_connection(|connection| history::list_pending_ocr_images(connection, query))
    })
    .await
}

#[tauri::command]
async fn get_clip_payload(
    id: String,
    history_state: State<'_, HistoryRuntimeState>,
) -> Result<Option<history::HistoryItem>, String> {
    run_history_operation(history_state.inner().clone(), move |runtime| {
        runtime.with_connection(|connection| history::get_clip_payload(connection, &id))
    })
    .await
}

#[tauri::command]
async fn get_clip_thumbnail(
    id: String,
    history_state: State<'_, HistoryRuntimeState>,
) -> Result<Option<String>, String> {
    let state = history_state.inner().clone();
    let lookup_id = id.clone();
    let lookup = run_history_operation(state.clone(), move |runtime| {
        runtime.with_connection(|connection| {
            history::load_clip_thumbnail_source(connection, &lookup_id)
        })
    })
    .await?;
    match lookup {
        history::ClipThumbnailLookup::Missing => Ok(None),
        history::ClipThumbnailLookup::Cached(thumbnail_png) => {
            // 缓存缩略图已受字节上限约束（通常仅数 KB），锁已释放，直接内联编码避免额外线程池切换。
            Ok(Some(history::encode_thumbnail_data_url(&thumbnail_png)))
        }
        history::ClipThumbnailLookup::Source(source) => {
            // 大图解码、缩放与 PNG/Base64 编码在锁外执行，避免缩略图冷启动阻塞历史查询。
            let history::ClipThumbnailSource {
                png: source_png,
                image_hash,
                copied_at,
                updated_at,
            } = source;
            let (thumbnail_png, data_url) = tauri::async_runtime::spawn_blocking(move || {
                let thumbnail_png = history::render_clip_thumbnail_png(&source_png)?;
                let data_url = history::encode_thumbnail_data_url(&thumbnail_png);
                Ok::<_, String>((thumbnail_png, data_url))
            })
            .await
            .map_err(|_| HISTORY_RUNTIME_WORKER_FAILED.to_owned())??;
            let _ = run_history_operation(state, move |runtime| {
                runtime.with_connection(|connection| {
                    history::store_clip_thumbnail_if_present(
                        connection,
                        &id,
                        image_hash.as_deref(),
                        &copied_at,
                        updated_at.as_deref(),
                        &thumbnail_png,
                    )
                })
            })
            .await;
            Ok(Some(data_url))
        }
    }
}

#[tauri::command]
async fn detect_clip_qr(
    id: String,
    history_state: State<'_, HistoryRuntimeState>,
    qr_state: State<'_, QrRuntimeState>,
) -> Result<Vec<String>, String> {
    let _permit = qr_state.try_reserve()?;
    let png = run_history_operation(history_state.inner().clone(), move |runtime| {
        runtime
            .with_connection(|connection| history::load_stored_image_for_analysis(connection, &id))
    })
    .await?
    .ok_or_else(|| "二维码图片不存在".to_owned())?;
    tauri::async_runtime::spawn_blocking(move || qr::decode_qr_png(&png))
        .await
        .map_err(|_| "二维码识别后台任务异常结束".to_owned())?
        .map_err(|failure| match failure {
            qr::QrFailure::Oversized => "二维码图片超过本地识别限制".to_owned(),
            qr::QrFailure::Decode => "二维码图片无法解码".to_owned(),
        })
}

#[tauri::command]
async fn get_storage_stats(
    history_state: State<'_, HistoryRuntimeState>,
) -> Result<history::StorageStats, String> {
    run_history_operation(history_state.inner().clone(), |runtime| {
        runtime.with_connection(|connection| history::get_storage_stats(connection))
    })
    .await
}

#[tauri::command]
async fn clear_ordinary_history(
    history_state: State<'_, HistoryRuntimeState>,
) -> Result<u64, String> {
    run_history_operation(history_state.inner().clone(), |runtime| {
        runtime.clear_ordinary_history()
    })
    .await
}

#[tauri::command]
fn load_user_settings(
    directory: State<'_, HistoryDataDirectory>,
) -> Result<Option<serde_json::Value>, String> {
    user_settings::load(&directory.0)
}

#[tauri::command]
async fn save_user_settings(
    settings: serde_json::Value,
    directory: State<'_, HistoryDataDirectory>,
) -> Result<(), String> {
    let data_directory = directory.0.clone();
    tauri::async_runtime::spawn_blocking(move || user_settings::save(&data_directory, &settings))
        .await
        .map_err(|_| "保存设置后台任务异常结束".to_owned())?
}

#[tauri::command]
async fn open_history_data_directory(
    directory: State<'_, HistoryDataDirectory>,
) -> Result<bool, String> {
    let path = directory.0.to_string_lossy().into_owned();
    system_actions::open_file_path(path).await
}

#[tauri::command]
async fn compact_history_database(
    history_state: State<'_, HistoryRuntimeState>,
) -> Result<history::StorageStats, String> {
    run_history_operation(history_state.inner().clone(), |runtime| {
        runtime.with_connection(|connection| history::compact_history_database(connection))
    })
    .await
}

#[tauri::command]
async fn create_history_backup(
    history_state: State<'_, HistoryRuntimeState>,
) -> Result<history::BackupResult, String> {
    let state = history_state.inner().clone();
    // 弹系统文件框前先校验并释放历史运行时锁，避免选路径期间阻塞剪贴板记录和查询。
    run_history_operation(state.clone(), |runtime| runtime.with_connection(|_| Ok(()))).await?;
    let Some(destination) =
        tauri::async_runtime::spawn_blocking(system_actions::choose_history_backup_destination)
            .await
            .map_err(|_| HISTORY_RUNTIME_WORKER_FAILED.to_owned())??
    else {
        return Ok(history::BackupResult::Cancelled {});
    };
    run_history_operation(state, move |runtime| runtime.create_backup_at(&destination)).await
}

#[tauri::command]
async fn prepare_history_restore(
    history_state: State<'_, HistoryRuntimeState>,
) -> Result<history::PreparedRestoreResult, String> {
    let state = history_state.inner().clone();
    run_history_operation(state.clone(), |runtime| runtime.with_connection(|_| Ok(()))).await?;
    let Some(source) =
        tauri::async_runtime::spawn_blocking(system_actions::choose_history_restore_source)
            .await
            .map_err(|_| HISTORY_RUNTIME_WORKER_FAILED.to_owned())??
    else {
        return Ok(history::PreparedRestoreResult::Cancelled {});
    };
    run_history_operation(state, move |runtime| {
        runtime.prepare_restore_source(&source)
    })
    .await
}

#[tauri::command]
async fn commit_history_restore(
    token: String,
    history_state: State<'_, HistoryRuntimeState>,
) -> Result<history::RestoreResult, String> {
    run_history_operation(history_state.inner().clone(), move |runtime| {
        runtime.commit_restore_token(&token)
    })
    .await
}

#[tauri::command]
async fn discard_history_restore(
    token: String,
    history_state: State<'_, HistoryRuntimeState>,
) -> Result<history::DiscardRestoreResult, String> {
    run_history_operation(history_state.inner().clone(), move |runtime| {
        runtime.discard_restore(&token)
    })
    .await
}

#[tauri::command]
async fn get_history_health(
    history_state: State<'_, HistoryRuntimeState>,
) -> Result<history::HistoryHealth, String> {
    run_history_operation(
        history_state.inner().clone(),
        |runtime| Ok(runtime.health()),
    )
    .await
}

#[tauri::command]
async fn list_history_collections(
    history_state: State<'_, HistoryRuntimeState>,
) -> Result<Vec<history::Collection>, String> {
    run_history_operation(history_state.inner().clone(), |runtime| {
        runtime.with_connection(|connection| history::list_history_collections(connection))
    })
    .await
}

#[tauri::command]
async fn create_history_collection(
    name: String,
    history_state: State<'_, HistoryRuntimeState>,
) -> Result<history::Collection, String> {
    run_history_operation(history_state.inner().clone(), move |runtime| {
        runtime.with_connection(|connection| history::create_history_collection(connection, &name))
    })
    .await
}

#[tauri::command]
async fn rename_history_collection(
    id: String,
    name: String,
    history_state: State<'_, HistoryRuntimeState>,
) -> Result<history::Collection, String> {
    run_history_operation(history_state.inner().clone(), move |runtime| {
        runtime.with_connection(|connection| {
            history::rename_history_collection(connection, &id, &name)
        })
    })
    .await
}

#[tauri::command]
async fn delete_history_collection(
    id: String,
    history_state: State<'_, HistoryRuntimeState>,
) -> Result<history::CollectionDeleteResult, String> {
    run_history_operation(history_state.inner().clone(), move |runtime| {
        runtime.with_connection(|connection| history::delete_history_collection(connection, &id))
    })
    .await
}

#[tauri::command]
async fn save_history_snippet(
    draft: history::SnippetDraft,
    history_state: State<'_, HistoryRuntimeState>,
) -> Result<history::HistoryItem, String> {
    run_history_operation(history_state.inner().clone(), move |runtime| {
        runtime.with_connection(|connection| history::save_history_snippet(connection, draft))
    })
    .await
}

#[tauri::command]
async fn apply_history_batch(
    target: history::BatchTarget,
    action: history::BatchAction,
    history_state: State<'_, HistoryRuntimeState>,
) -> Result<history::BatchResult, String> {
    run_history_operation(history_state.inner().clone(), move |runtime| {
        runtime.apply_batch(target, action)
    })
    .await
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum OcrErrorReason {
    Busy,
    Database,
    QueueFull,
    Unknown,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum OcrCommandResult {
    Applied {
        ocr_status: &'static str,
        #[serde(skip_serializing_if = "Option::is_none")]
        ocr_text: Option<String>,
    },
    Stale {},
    Error {
        reason: OcrErrorReason,
    },
}

fn history_ocr_error(error: &str) -> OcrCommandResult {
    let lower = error.to_ascii_lowercase();
    let reason = if lower.contains("busy")
        || lower.contains("locked")
        || error == HISTORY_RUNTIME_UNAVAILABLE
    {
        OcrErrorReason::Busy
    } else {
        OcrErrorReason::Database
    };
    OcrCommandResult::Error { reason }
}

fn terminal_ocr_patch(
    outcome: Result<ocr::OcrOutcome, ocr::OcrFailure>,
) -> (&'static str, Option<String>) {
    match outcome {
        Ok(ocr::OcrOutcome::Completed(text)) => ("completed", Some(text)),
        Ok(ocr::OcrOutcome::Unavailable) => ("unavailable", None),
        Ok(ocr::OcrOutcome::Oversized) | Err(ocr::OcrFailure::Oversized) => ("oversized", None),
        Err(ocr::OcrFailure::Decode | ocr::OcrFailure::Winrt) => ("failed", None),
    }
}

async fn apply_native_ocr_patch(
    history_state: HistoryRuntimeState,
    ocr_runtime: ocr::OcrRuntime,
    expected_generation: u64,
    id: String,
    image_hash: String,
    status: &'static str,
    text: Option<String>,
) -> OcrCommandResult {
    let patch_text = text.clone();
    match run_history_operation(history_state, move |runtime| {
        runtime.with_connection(|connection| {
            ocr_runtime
                .commit_if_current(expected_generation, || {
                    history::apply_ocr_patch(
                        connection,
                        &id,
                        &image_hash,
                        status,
                        patch_text.as_deref(),
                    )
                })
                .unwrap_or(Ok(false))
        })
    })
    .await
    {
        Ok(true) => OcrCommandResult::Applied {
            ocr_status: status,
            ocr_text: text,
        },
        Ok(false) => OcrCommandResult::Stale {},
        Err(error) => history_ocr_error(&error),
    }
}

async fn recognize_clip_image_inner(
    id: String,
    image_hash: String,
    history_state: State<'_, HistoryRuntimeState>,
    ocr_state: State<'_, ocr::OcrRuntime>,
) -> OcrCommandResult {
    // Reserve before entering the blocking history lane or loading the PNG BLOB.
    // The RAII permit remains held through the final conditional database patch.
    let command_permit = match ocr_state.try_reserve() {
        Ok(permit) => permit,
        Err(ocr::OcrSubmitError::Disabled) => return OcrCommandResult::Stale {},
        Err(ocr::OcrSubmitError::QueueFull) => {
            return OcrCommandResult::Error {
                reason: OcrErrorReason::QueueFull,
            }
        }
    };
    let command_generation = command_permit.generation();
    let stored = match run_history_operation(history_state.inner().clone(), {
        let id = id.clone();
        let image_hash = image_hash.clone();
        move |runtime| {
            runtime.with_connection(|connection| {
                history::load_stored_ocr_image(connection, &id, &image_hash)
            })
        }
    })
    .await
    {
        Ok(stored) => stored,
        Err(error) => return history_ocr_error(&error),
    };

    let png = match stored {
        history::StoredOcrImage::Ready(png) => png,
        history::StoredOcrImage::Stale => return OcrCommandResult::Stale {},
        history::StoredOcrImage::Decode => {
            return apply_native_ocr_patch(
                history_state.inner().clone(),
                ocr_state.inner().clone(),
                command_generation,
                id,
                image_hash,
                "failed",
                None,
            )
            .await;
        }
        history::StoredOcrImage::Oversized => {
            if ocr_state.enabled_generation() != Some(command_generation) {
                return OcrCommandResult::Stale {};
            }
            return apply_native_ocr_patch(
                history_state.inner().clone(),
                ocr_state.inner().clone(),
                command_generation,
                id,
                image_hash,
                "oversized",
                None,
            )
            .await;
        }
    };

    let ticket = match ocr_state.submit_reserved(command_permit, png) {
        Ok(ticket) => ticket,
        Err(ocr::OcrSubmitError::Disabled) => return OcrCommandResult::Stale {},
        Err(ocr::OcrSubmitError::QueueFull) => {
            return OcrCommandResult::Error {
                reason: OcrErrorReason::QueueFull,
            }
        }
    };
    let (received, _command_permit) =
        match tauri::async_runtime::spawn_blocking(move || ticket.wait()).await {
            Ok(received) => received,
            Err(_) => {
                return OcrCommandResult::Error {
                    reason: OcrErrorReason::Unknown,
                }
            }
        };
    let outcome = match received {
        Ok(outcome) => outcome,
        Err(ocr::OcrReceiveError::Disabled) => return OcrCommandResult::Stale {},
        Err(ocr::OcrReceiveError::Disconnected) => {
            return OcrCommandResult::Error {
                reason: OcrErrorReason::Unknown,
            }
        }
    };
    if ocr_state.enabled_generation() != Some(command_generation) {
        return OcrCommandResult::Stale {};
    }
    let (status, text) = terminal_ocr_patch(outcome);
    apply_native_ocr_patch(
        history_state.inner().clone(),
        ocr_state.inner().clone(),
        command_generation,
        id,
        image_hash,
        status,
        text,
    )
    .await
}

async fn mark_clip_ocr_failed_inner(
    id: String,
    image_hash: String,
    history_state: State<'_, HistoryRuntimeState>,
    ocr_state: State<'_, ocr::OcrRuntime>,
) -> OcrCommandResult {
    let command_permit = match ocr_state.try_reserve() {
        Ok(permit) => permit,
        Err(ocr::OcrSubmitError::Disabled) => return OcrCommandResult::Stale {},
        Err(ocr::OcrSubmitError::QueueFull) => {
            return OcrCommandResult::Error {
                reason: OcrErrorReason::QueueFull,
            }
        }
    };
    let command_generation = command_permit.generation();
    apply_native_ocr_patch(
        history_state.inner().clone(),
        ocr_state.inner().clone(),
        command_generation,
        id,
        image_hash,
        "failed",
        None,
    )
    .await
}

#[tauri::command]
async fn recognize_clip_image(
    id: String,
    image_hash: String,
    history_state: State<'_, HistoryRuntimeState>,
    ocr_state: State<'_, ocr::OcrRuntime>,
) -> Result<OcrCommandResult, String> {
    Ok(recognize_clip_image_inner(id, image_hash, history_state, ocr_state).await)
}

#[tauri::command]
async fn mark_clip_ocr_failed(
    id: String,
    image_hash: String,
    history_state: State<'_, HistoryRuntimeState>,
    ocr_state: State<'_, ocr::OcrRuntime>,
) -> Result<OcrCommandResult, String> {
    Ok(mark_clip_ocr_failed_inner(id, image_hash, history_state, ocr_state).await)
}

#[tauri::command]
fn set_clipboard_ocr_enabled(enabled: bool, ocr_state: State<'_, ocr::OcrRuntime>) -> bool {
    ocr_state.set_enabled(enabled);
    enabled
}

#[tauri::command]
fn invalidate_clipboard_ocr(ocr_state: State<'_, ocr::OcrRuntime>) -> bool {
    ocr_state.invalidate()
}

fn log_paste_failure(
    reason: &'static str,
    identity: Option<&PasteTargetIdentity>,
    started: Instant,
) {
    #[cfg(target_os = "windows")]
    let (process, class) = identity.map_or((None, None), |target| {
        let process = process_image_path(target.process_id).and_then(|path| {
            path.file_name()
                .map(|name| name.to_string_lossy().into_owned())
        });
        let class = window_class_name(target.window_handle)
            .filter(|name| !name.contains(['/', '\\', ':']) && !name.chars().any(char::is_control));
        (process, class)
    });
    #[cfg(not(target_os = "windows"))]
    let (process, class): (Option<String>, Option<String>) = {
        let _ = identity;
        (None, None)
    };
    log::warn!(
        "粘贴降级: reason={reason} process={process:?} class={class:?} elapsed_ms={}",
        started.elapsed().as_millis()
    );
}

fn should_hide_panel_for_paste(mode: WindowMode, pinned: bool, input_ready: bool) -> bool {
    mode == WindowMode::Quick && !pinned && input_ready
}

struct PasteInvocation {
    mode: WindowMode,
    pinned: bool,
    session_id: u64,
    identity: Option<PasteTargetIdentity>,
}

impl PasteInvocation {
    fn capture(app: &AppHandle, paste_target: &PasteTarget) -> Self {
        let mode = app.state::<CurrentWindowMode>().get();
        let pinned = app.state::<QuickPanelPinned>().0.load(Ordering::Relaxed);
        let session_id = current_quick_panel_session_id(app);
        let identity = if mode == WindowMode::Quick {
            if pinned {
                refresh_pinned_paste_target(app, paste_target);
            }
            paste_target.snapshot()
        } else {
            recent_external_target()
        };
        Self {
            mode,
            pinned,
            session_id,
            identity,
        }
    }
}

fn paste_to_remembered_target(
    app: &AppHandle,
    paste_target: &PasteTarget,
    invocation: PasteInvocation,
    elevated_paste_enabled: bool,
    written_sequence: Option<u64>,
    expected: &ClipboardSnapshot,
) -> PasteAttempt {
    let started = Instant::now();
    let PasteInvocation {
        mode,
        pinned,
        session_id,
        identity,
    } = invocation;
    let quick = mode == WindowMode::Quick;
    let target_failure = match identity.as_ref() {
        _ if current_quick_panel_session_id(app) != session_id
            || app.state::<CurrentWindowMode>().get() != mode =>
        {
            Some((
                "paste_session_changed",
                metrics::PasteTerminalOutcome::TargetStale,
            ))
        }
        None => Some(("no_target", metrics::PasteTerminalOutcome::TargetMissing)),
        Some(identity) if !target_identity_is_current(identity) => {
            if quick && paste_target.clear_if_current(identity) {
                let _ = app.emit(PASTE_TARGET_EVENT, cleared_paste_target_payload(session_id));
            }
            Some(("target_stale", metrics::PasteTerminalOutcome::TargetStale))
        }
        _ => None,
    };
    if let Some((reason, terminal_outcome)) = target_failure {
        log_paste_failure(reason, identity.as_ref(), started);
        set_tray_status(app, "已复制，可手动粘贴");
        return PasteAttempt {
            result: PasteResult {
                copied: true,
                pasted: false,
                requires_elevation: false,
                panel_hidden: false,
                clipboard_changed: false,
            },
            terminal_outcome,
        };
    }
    let identity = identity.expect("validated paste target");
    let target_elevated = window_is_elevated(identity.window_handle).unwrap_or(true);
    let current_elevated = current_process_is_elevated().unwrap_or(false);
    let strategy = choose_paste_strategy(current_elevated, target_elevated, elevated_paste_enabled);
    let clipboard_ready = clipboard_ready_after_write(written_sequence, expected);
    let elevated_sequence = if clipboard_ready && strategy == PasteStrategy::ElevatedHelper {
        verified_elevated_clipboard_sequence(expected)
    } else {
        None
    };
    let input_ready =
        clipboard_ready && (strategy == PasteStrategy::Direct || elevated_sequence.is_some());
    if input_ready {
        allow_target_foreground(identity.process_id);
    }
    let hidden_window = if should_hide_panel_for_paste(mode, pinned, input_ready) {
        app.get_webview_window("main")
            .filter(|window| window.hide().is_ok())
    } else {
        None
    };
    if hidden_window.is_some() {
        thread::sleep(Duration::from_millis(55));
    }

    let outcome = match strategy {
        _ if !clipboard_ready => Err("clipboard_changed"),
        PasteStrategy::Direct => paste_into_window(&identity, written_sequence, expected),
        PasteStrategy::CopyOnly => Err("elevation_required"),
        PasteStrategy::ElevatedHelper => match elevated_sequence {
            Some(sequence) if launch_elevated_paste_helper(&identity, sequence) => Ok(()),
            _ if !clipboard_ready_after_write(written_sequence, expected) => {
                Err("clipboard_changed")
            }
            Some(_) => Err("uac_helper_failed"),
            None => Err("clipboard_sequence_unavailable"),
        },
    };
    if let Err(reason) = outcome {
        log_paste_failure(reason, Some(&identity), started);
    }
    let pasted = outcome.is_ok();
    let clipboard_changed = outcome == Err("clipboard_changed");
    let copied = !clipboard_changed;
    let mut panel_hidden = hidden_window.is_some();
    if let Some(window) = hidden_window {
        if clipboard_changed
            && current_quick_panel_session_id(app) == session_id
            && app.state::<CurrentWindowMode>().get() == WindowMode::Quick
        {
            // 切到目标时剪贴板可能再次变化，恢复这次仍可重试的面板和目标。
            if window.show().is_ok() {
                panel_hidden = false;
                let _ = window.set_focus();
            }
        }
        if panel_hidden && paste_target.clear_if_current(&identity) {
            let _ = app.emit(PASTE_TARGET_EVENT, cleared_paste_target_payload(session_id));
        }
    }
    set_tray_status(
        app,
        if pasted {
            TRAY_TOOLTIP
        } else if copied {
            "已复制，可手动粘贴"
        } else {
            "剪贴板已被更新，请重试"
        },
    );
    PasteAttempt {
        terminal_outcome: if outcome == Err("clipboard_sequence_unavailable") {
            metrics::PasteTerminalOutcome::ClipboardUnverified
        } else {
            paste_strategy_terminal_outcome(strategy, pasted)
        },
        result: PasteResult {
            copied,
            pasted,
            requires_elevation: copied && !pasted && strategy != PasteStrategy::Direct,
            panel_hidden,
            clipboard_changed,
        },
    }
}

fn paste_command_error(
    metrics: &AcceptanceMetricsState,
    reason: &'static str,
    started: Instant,
    error: String,
) -> Result<PasteResult, String> {
    log_paste_failure(reason, None, started);
    let _ = metrics.record_paste_terminal(metrics::PasteTerminalOutcome::ClipboardWriteFailed);
    Err(error)
}

fn finish_paste_attempt(
    metrics: &AcceptanceMetricsState,
    attempt: PasteAttempt,
) -> Result<PasteResult, String> {
    let _ = metrics.record_paste_terminal(attempt.terminal_outcome);
    Ok(attempt.result)
}

#[tauri::command]
// Tauri command 保持顶层参数；状态参数由运行时注入，不能打包进前端请求。
#[allow(clippy::too_many_arguments)]
async fn paste_clipboard_text(
    text: String,
    app: AppHandle,
    internal_writes: State<'_, InternalClipboardWrites>,
    paste_target: State<'_, PasteTarget>,
    elevated_paste: State<'_, ElevatedPasteEnabled>,
    metrics_state: State<'_, AcceptanceMetricsState>,
) -> Result<PasteResult, String> {
    let started = Instant::now();
    let invocation = PasteInvocation::capture(&app, &paste_target);
    let internal_writes = internal_writes.inner().clone();
    let paste_target = paste_target.inner().clone();
    let elevated_paste_enabled = elevated_paste.0.load(Ordering::Relaxed);
    let metrics_state = metrics_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let expected = ClipboardSnapshot::Text(text.clone());
        let _paste_guard = paste_operation_access()?;
        let access = clipboard_write_access()?;
        let clipboard_sequence = match write_internal_clipboard(&internal_writes, &expected, || {
            write_text_to_clipboard(&text)
        }) {
            Ok(sequence) => sequence,
            Err(error) => {
                drop(access);
                return paste_command_error(
                    &metrics_state,
                    "clipboard_write_failed",
                    started,
                    error,
                );
            }
        };
        drop(access);
        finish_paste_attempt(
            &metrics_state,
            paste_to_remembered_target(
                &app,
                &paste_target,
                invocation,
                elevated_paste_enabled,
                clipboard_sequence,
                &expected,
            ),
        )
    })
    .await
    .map_err(|_| "文本粘贴后台任务异常结束".to_owned())?
}

#[tauri::command]
// Tauri command 保持顶层 camelCase 参数；状态参数由运行时注入，不能打包进前端请求。
#[allow(clippy::too_many_arguments)]
async fn paste_clipboard_formats(
    plain_text: String,
    html: Option<String>,
    rtf_base64: Option<String>,
    app: AppHandle,
    paste_target: State<'_, PasteTarget>,
    elevated_paste: State<'_, ElevatedPasteEnabled>,
    metrics_state: State<'_, AcceptanceMetricsState>,
) -> Result<PasteResult, String> {
    let started = Instant::now();
    let invocation = PasteInvocation::capture(&app, &paste_target);
    let paste_target = paste_target.inner().clone();
    let elevated_paste_enabled = elevated_paste.0.load(Ordering::Relaxed);
    let metrics_state = metrics_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let package = match clipboard_formats::prepare_format_package(
            &plain_text,
            html.as_deref(),
            rtf_base64.as_deref(),
        ) {
            Ok(expected) => expected,
            Err(error) => {
                return paste_command_error(
                    &metrics_state,
                    "clipboard_payload_invalid",
                    started,
                    error,
                );
            }
        };
        let expected = ClipboardSnapshot::Package(package.clone());
        let _paste_guard = paste_operation_access()?;
        let access = clipboard_write_access()?;
        let clipboard_sequence = match clipboard_formats::write_format_package(&package) {
            Ok(sequence) => sequence,
            Err(error) => {
                drop(access);
                return paste_command_error(
                    &metrics_state,
                    "clipboard_write_failed",
                    started,
                    error,
                );
            }
        };
        drop(access);
        finish_paste_attempt(
            &metrics_state,
            paste_to_remembered_target(
                &app,
                &paste_target,
                invocation,
                elevated_paste_enabled,
                clipboard_sequence,
                &expected,
            ),
        )
    })
    .await
    .map_err(|_| "富文本粘贴后台任务异常结束".to_owned())?
}

#[tauri::command]
// Tauri command 保持顶层参数；状态参数由运行时注入，不能打包进前端请求。
async fn paste_clipboard_files(
    paths: Vec<String>,
    app: AppHandle,
    paste_target: State<'_, PasteTarget>,
    elevated_paste: State<'_, ElevatedPasteEnabled>,
    metrics_state: State<'_, AcceptanceMetricsState>,
) -> Result<PasteResult, String> {
    let started = Instant::now();
    let invocation = PasteInvocation::capture(&app, &paste_target);
    let paste_target = paste_target.inner().clone();
    let elevated_paste_enabled = elevated_paste.0.load(Ordering::Relaxed);
    let metrics_state = metrics_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let package = match clipboard_formats::prepare_file_package(&paths) {
            Ok(expected) => expected,
            Err(error) => {
                return paste_command_error(
                    &metrics_state,
                    "clipboard_payload_invalid",
                    started,
                    error,
                );
            }
        };
        if let Err(error) = check_file_copy_sources(&paths) {
            return paste_command_error(
                &metrics_state,
                "clipboard_file_source_missing",
                started,
                error,
            );
        }
        let expected = ClipboardSnapshot::Package(package.clone());
        let _paste_guard = paste_operation_access()?;
        let access = clipboard_write_access()?;
        let clipboard_sequence = match clipboard_formats::write_format_package(&package) {
            Ok(sequence) => sequence,
            Err(error) => {
                drop(access);
                return paste_command_error(
                    &metrics_state,
                    "clipboard_write_failed",
                    started,
                    error,
                );
            }
        };
        drop(access);
        finish_paste_attempt(
            &metrics_state,
            paste_to_remembered_target(
                &app,
                &paste_target,
                invocation,
                elevated_paste_enabled,
                clipboard_sequence,
                &expected,
            ),
        )
    })
    .await
    .map_err(|_| "文件粘贴后台任务异常结束".to_owned())?
}

#[tauri::command]
// Tauri command 保持顶层参数；状态参数由运行时注入，不能打包进前端请求。
#[allow(clippy::too_many_arguments)]
async fn paste_clipboard_image(
    data_url: String,
    app: AppHandle,
    internal_writes: State<'_, InternalClipboardWrites>,
    paste_target: State<'_, PasteTarget>,
    elevated_paste: State<'_, ElevatedPasteEnabled>,
    metrics_state: State<'_, AcceptanceMetricsState>,
) -> Result<PasteResult, String> {
    let started = Instant::now();
    let invocation = PasteInvocation::capture(&app, &paste_target);
    let internal_writes = internal_writes.inner().clone();
    let paste_target = paste_target.inner().clone();
    let elevated_paste_enabled = elevated_paste.0.load(Ordering::Relaxed);
    let metrics_state = metrics_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let decoded = match decode_clipboard_image_with_png(&data_url) {
            Ok(decoded) => decoded,
            Err(error) => {
                return paste_command_error(
                    &metrics_state,
                    "clipboard_payload_invalid",
                    started,
                    error,
                );
            }
        };
        #[cfg(target_os = "windows")]
        let dibv5 = match clipboard_formats::build_dibv5_from_rgba(
            decoded.width,
            decoded.height,
            &decoded.rgba_bytes,
        ) {
            Some(dibv5) => dibv5,
            None => {
                return paste_command_error(
                    &metrics_state,
                    "clipboard_payload_invalid",
                    started,
                    "无法构造剪贴板 DIBV5 图片数据".to_owned(),
                );
            }
        };
        let png_bytes = decoded.png_bytes;
        let expected = ClipboardSnapshot::Image {
            width: decoded.width,
            height: decoded.height,
            bytes: decoded.rgba_bytes,
            png_bytes: None,
            omitted_formats: Vec::new(),
        };
        let _paste_guard = paste_operation_access()?;
        let access = clipboard_write_access()?;
        let clipboard_sequence = match write_internal_clipboard(&internal_writes, &expected, || {
            #[cfg(target_os = "windows")]
            {
                clipboard_formats::write_image_package(&png_bytes, &dibv5)
            }
            #[cfg(not(target_os = "windows"))]
            {
                let _ = &png_bytes;
                write_expected_image_fallback(&expected)
            }
        }) {
            Ok(sequence) => sequence,
            Err(error) => {
                drop(access);
                return paste_command_error(
                    &metrics_state,
                    "clipboard_write_failed",
                    started,
                    error,
                );
            }
        };
        drop(access);
        finish_paste_attempt(
            &metrics_state,
            paste_to_remembered_target(
                &app,
                &paste_target,
                invocation,
                elevated_paste_enabled,
                clipboard_sequence,
                &expected,
            ),
        )
    })
    .await
    .map_err(|_| "图片粘贴后台任务异常结束".to_owned())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if let Some(exit_code) = maybe_run_elevated_paste_helper() {
        std::process::exit(exit_code);
    }
    if !main_process_startup_allowed(current_process_is_elevated()) {
        show_elevated_main_process_warning();
        std::process::exit(2);
    }

    let process_arguments = std::env::args_os().collect::<Vec<_>>();
    let start_hidden = process_arguments
        .iter()
        .any(|argument| argument == "--hidden");
    let acceptance_mode = metrics::acceptance_metrics_enabled(&process_arguments);
    let acceptance_profile_override =
        std::env::var_os(metrics::ACCEPTANCE_PROFILE_ENV).map(PathBuf::from);
    let acceptance_profile = match metrics::prepare_acceptance_profile(
        acceptance_mode,
        acceptance_profile_override.as_deref(),
        &std::env::temp_dir(),
        SystemTime::now(),
    ) {
        Ok(profile) => profile,
        Err(_) => {
            eprintln!("验收 profile 校验失败；拒绝启动以保护正常用户数据");
            std::process::exit(2);
        }
    };
    // 先让前端应用便携隐私设置，再恢复记录。
    let capture_control = CaptureControl(Arc::new(AtomicBool::new(true)));
    let capture_health = CaptureHealth::default();
    let internal_clipboard_writes = InternalClipboardWrites::default();
    let capture_menu_item = CaptureMenuItem::default();
    let quit_requested = QuitRequested::default();
    let elevated_paste_enabled = ElevatedPasteEnabled(Arc::new(AtomicBool::new(true)));
    let capture_exclusions = CaptureExclusions::default();
    let current_shortcut = CurrentGlobalShortcut::default();
    let current_window_mode = CurrentWindowMode::default();
    let current_quick_panel_session = CurrentQuickPanelSession::default();
    let quick_panel_pinned = QuickPanelPinned::default();
    let last_quick_panel_auto_hide = LastQuickPanelAutoHide::default();
    let onboarding_window_active = OnboardingWindowActive::default();
    let paste_target = PasteTarget::default();
    let open_shortcut = parse_configured_shortcut(DEFAULT_GLOBAL_SHORTCUT)
        .expect("default global shortcut must remain valid");

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            activate_quick_panel_from_foreground(app, Some(Instant::now()), true);
        }))
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .manage(capture_control.clone())
        .manage(capture_health.clone())
        .manage(internal_clipboard_writes.clone())
        .manage(capture_menu_item.clone())
        .manage(quit_requested)
        .manage(updater::UpdateRuntime::default())
        .manage(elevated_paste_enabled)
        .manage(capture_exclusions.clone())
        .manage(current_shortcut)
        .manage(current_window_mode)
        .manage(current_quick_panel_session)
        .manage(quick_panel_pinned)
        .manage(last_quick_panel_auto_hide)
        .manage(QrRuntimeState::default())
        .manage(onboarding_window_active)
        .manage(paste_target)
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, _shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        activate_quick_panel_from_foreground(app, Some(Instant::now()), false);
                    }
                })
                .build(),
        )
        .setup(move |app| {
            if !acceptance_mode {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(3))
                        .max_file_size(256_000)
                        .build(),
                )?;
                diagnostics::install();
            }
            let executable_path = std::env::current_exe()?;
            let history_data_directory =
                resolve_history_data_directory(acceptance_profile.as_deref(), &executable_path)
                    .map_err(std::io::Error::other)?;
            let metrics_state = if acceptance_mode && acceptance_profile.is_some() {
                AcceptanceMetricsState::enabled(&history_data_directory)
            } else {
                AcceptanceMetricsState::default()
            };
            if !app.manage(HistoryDataDirectory(history_data_directory.clone())) {
                return Err(std::io::Error::other("历史数据目录被重复注册").into());
            }
            if !app.manage(metrics_state.clone()) {
                return Err(std::io::Error::other("验收指标运行时被重复注册").into());
            }
            metrics_state.schedule_flush();
            // 先在后台线程并行打开/校验历史库，与 OCR、快捷键和托盘初始化重叠以缩短冷启动阻塞。
            let history_init_handle = spawn_history_runtime_initialization(history_data_directory)
                .map_err(std::io::Error::other)?;
            let ocr_runtime = ocr::OcrRuntime::new()
                .map_err(|_| std::io::Error::other("无法启动本地 OCR 运行时"))?;
            if !app.manage(ocr_runtime) {
                return Err(std::io::Error::other("OCR 运行时被重复注册").into());
            }
            tauri::async_runtime::spawn_blocking(updater::cleanup_stale_update_directories);
            if let Err(error) = app.global_shortcut().register(open_shortcut) {
                log::warn!("全局快捷键 Ctrl+Shift+V 注册失败: {error}");
            }

            let show_item = MenuItem::with_id(app, "show", "打开闪电剪贴板", true, None::<&str>)?;
            let library_item =
                MenuItem::with_id(app, "show-library", "管理剪贴板", true, None::<&str>)?;
            let settings_item =
                MenuItem::with_id(app, "show-settings", "设置…", true, None::<&str>)?;
            let pause_item = MenuItem::with_id(
                app,
                "toggle-capture",
                capture_menu_text(true),
                true,
                None::<&str>,
            )?;
            let update_item =
                MenuItem::with_id(app, "check-update", "检查更新…", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &show_item,
                    &library_item,
                    &settings_item,
                    &pause_item,
                    &update_item,
                    &quit_item,
                ],
            )?;
            let pause_item_for_menu = pause_item.clone();
            capture_menu_item.replace(pause_item.clone());
            let mut tray_builder = TrayIconBuilder::with_id(TRAY_ID)
                .tooltip(TRAY_TOOLTIP)
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "show" => activate_quick_panel_from_foreground(app, Some(Instant::now()), true),
                    "show-library" => open_library_from_tray(app, || {
                        app.emit(LIBRARY_OPEN_REQUESTED_EVENT, TrayLibrarySection::All)
                    }),
                    "show-settings" => open_library_from_tray(app, || {
                        app.emit(LIBRARY_OPEN_REQUESTED_EVENT, TrayLibrarySection::Settings)
                    }),
                    "toggle-capture" => {
                        let control = app.state::<CaptureControl>();
                        let paused = !control.0.fetch_xor(true, Ordering::Relaxed);
                        let _ = pause_item_for_menu.set_text(capture_menu_text(paused));
                        let _ = app.emit(CAPTURE_STATE_EVENT, CaptureStatePayload { paused });
                    }
                    "check-update" => {
                        open_library_from_tray(app, || app.emit(UPDATE_CHECK_REQUESTED_EVENT, ()))
                    }
                    "quit" => request_app_quit(app),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if app
                            .state::<LastQuickPanelAutoHide>()
                            .take_if_recent(Instant::now())
                        {
                            return;
                        }
                        activate_quick_panel_from_foreground(app, Some(Instant::now()), true);
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            tray_builder.build(app)?;

            #[cfg(target_os = "windows")]
            start_foreground_tracking(app.handle());
            if let Err(error) = set_screen_capture_protection(
                initial_screen_capture_protection(),
                app.handle().clone(),
            ) {
                log::warn!("首次显示前无法应用窗口捕获策略: {error}");
            }
            let history_state = history_init_handle
                .join()
                .map_err(|_| std::io::Error::other("历史初始化线程异常结束"))?
                .map_err(std::io::Error::other)?;
            if !app.manage(history_state.clone()) {
                return Err(std::io::Error::other("历史运行时被重复注册").into());
            }
            start_history_maintenance(&history_state).map_err(std::io::Error::other)?;
            start_clipboard_monitor(
                app.handle().clone(),
                capture_control.clone(),
                capture_exclusions.clone(),
                capture_health.clone(),
                internal_clipboard_writes.clone(),
                metrics_state.clone(),
            );
            if !start_hidden {
                let _ = show_quick_panel(app.handle(), None, None, false, None);
            }
            log::info!("QuickPaste ready");
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            } else if let WindowEvent::Focused(focused) = event {
                let mode = window.app_handle().state::<CurrentWindowMode>().get();
                let pinned = window
                    .app_handle()
                    .state::<QuickPanelPinned>()
                    .0
                    .load(Ordering::Relaxed);
                if pinned && mode == WindowMode::Quick {
                    update_visible_pinned_paste_target(window.app_handle());
                }
                let onboarding_active = window.app_handle().state::<OnboardingWindowActive>().get();
                let native_window_foreground = native_window_is_foreground(window);
                if should_auto_hide_quick_panel(
                    mode,
                    *focused,
                    pinned,
                    onboarding_active,
                    native_window_foreground,
                ) && window.hide().is_ok()
                {
                    window
                        .app_handle()
                        .state::<LastQuickPanelAutoHide>()
                        .record(Instant::now());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            set_capture_paused,
            get_capture_availability,
            set_capture_exclusions,
            set_elevated_paste_enabled,
            set_global_shortcut,
            set_window_mode,
            set_quick_panel_pinned,
            set_onboarding_window_active,
            record_quick_panel_first_frame,
            get_launch_at_startup,
            set_launch_at_startup,
            set_screen_capture_protection,
            write_clipboard_text,
            write_clipboard_image,
            write_clipboard_formats,
            write_clipboard_files,
            paste_clipboard_text,
            paste_clipboard_formats,
            paste_clipboard_files,
            paste_clipboard_image,
            system_actions::open_external_link,
            system_actions::open_file_path,
            system_actions::reveal_file_path,
            system_actions::save_clipboard_image,
            load_clipboard_history,
            apply_history_mutation,
            query_clipboard_history,
            list_pending_ocr_images,
            get_clip_payload,
            get_clip_thumbnail,
            detect_clip_qr,
            get_storage_stats,
            clear_ordinary_history,
            load_user_settings,
            save_user_settings,
            open_history_data_directory,
            compact_history_database,
            create_history_backup,
            prepare_history_restore,
            commit_history_restore,
            discard_history_restore,
            get_history_health,
            list_history_collections,
            create_history_collection,
            rename_history_collection,
            delete_history_collection,
            save_history_snippet,
            apply_history_batch,
            recognize_clip_image,
            mark_clip_ocr_failed,
            set_clipboard_ocr_enabled,
            invalidate_clipboard_ocr,
            cancel_app_quit,
            exit_app,
            updater::check_for_update,
            updater::download_update,
            updater::install_downloaded_update,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                #[cfg(target_os = "windows")]
                let _ = unhook_foreground_tracking_on_owner_thread();
                prepare_app_shutdown(app_handle);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_data_directory_is_portable_and_keeps_acceptance_profiles_isolated() {
        let executable = Path::new(r"C:\Apps\QuickPaste\QuickPaste.exe");
        assert_eq!(
            resolve_history_data_directory(None, executable).expect("portable data directory"),
            PathBuf::from(r"C:\Apps\QuickPaste\data")
        );

        let acceptance_profile = Path::new(r"C:\Temp\quickpaste-acceptance");
        assert_eq!(
            resolve_history_data_directory(Some(acceptance_profile), executable)
                .expect("isolated acceptance profile"),
            acceptance_profile
        );
    }

    #[test]
    fn portable_history_data_directory_requires_an_executable_parent() {
        assert!(resolve_history_data_directory(None, Path::new("QuickPaste.exe")).is_err());
    }

    fn temporary_history_lane_directory(name: &str) -> PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(1);
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock")
            .as_nanos();
        let counter = COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "quickpaste-lib-history-{name}-{}-{nonce}-{counter}",
            std::process::id()
        ));
        fs::create_dir(&path).expect("create isolated history lane directory");
        path
    }

    #[test]
    fn history_runtime_clones_share_one_serial_lane() {
        use std::sync::atomic::AtomicUsize;

        let directory = temporary_history_lane_directory("serial-lane");
        let runtime = history::HistoryRuntime::open(directory.clone()).expect("open history lane");
        let state = HistoryRuntimeState::new(runtime);
        let sibling = state.clone();
        assert!(state.shares_runtime_with(&sibling));

        let active = Arc::new(AtomicUsize::new(0));
        let maximum = Arc::new(AtomicUsize::new(0));
        let mut workers = Vec::new();
        for lane in [state.clone(), sibling] {
            let active = active.clone();
            let maximum = maximum.clone();
            workers.push(thread::spawn(move || {
                execute_history_operation(lane, |_| {
                    let now = active.fetch_add(1, Ordering::SeqCst) + 1;
                    maximum.fetch_max(now, Ordering::SeqCst);
                    thread::sleep(Duration::from_millis(25));
                    active.fetch_sub(1, Ordering::SeqCst);
                    Ok(())
                })
                .expect("serialized history operation");
            }));
        }
        for worker in workers {
            worker.join().expect("history lane worker");
        }
        assert_eq!(maximum.load(Ordering::SeqCst), 1);

        drop(state);
        fs::remove_dir_all(directory).expect("remove history lane directory");
    }

    #[test]
    fn history_maintenance_can_only_be_started_once_per_managed_lane() {
        assert_eq!(
            history::HISTORY_MAINTENANCE_INTERVAL,
            Duration::from_secs(30)
        );
        let directory = temporary_history_lane_directory("maintenance-once");
        let runtime = history::HistoryRuntime::open(directory.clone()).expect("open history lane");
        let state = HistoryRuntimeState::new(runtime);
        let starts = Arc::new(AtomicU64::new(0));

        for _ in 0..3 {
            let starts = starts.clone();
            state
                .try_start_maintenance_with(move |_| {
                    starts.fetch_add(1, Ordering::SeqCst);
                    Ok(())
                })
                .expect("claim bounded maintenance loop");
        }
        assert_eq!(starts.load(Ordering::SeqCst), 1);

        drop(state);
        fs::remove_dir_all(directory).expect("remove history lane directory");
    }

    #[test]
    fn history_worker_join_and_mutex_poison_errors_are_content_free() {
        let directory = temporary_history_lane_directory("worker-errors");
        let runtime = history::HistoryRuntime::open(directory.clone()).expect("open history lane");
        let state = HistoryRuntimeState::new(runtime);

        let worker_error = tauri::async_runtime::block_on(run_history_operation(
            state.clone(),
            |_| -> Result<(), String> { panic!("injected history worker panic") },
        ));
        assert_eq!(worker_error, Err(HISTORY_RUNTIME_WORKER_FAILED.to_owned()));
        assert_eq!(
            execute_history_operation(state.clone(), |_| Ok(())),
            Err(HISTORY_RUNTIME_UNAVAILABLE.to_owned())
        );

        drop(state);
        fs::remove_dir_all(directory).expect("remove history lane directory");
    }

    #[test]
    fn managed_restore_commit_keeps_the_reopened_lane_usable() {
        let root = temporary_history_lane_directory("restore-reopen");
        let live_directory = root.join("live");
        let source_directory = root.join("source");
        fs::create_dir(&live_directory).expect("create live directory");
        fs::create_dir(&source_directory).expect("create source directory");

        let source = history::HistoryRuntime::open(source_directory.clone())
            .expect("open restore source runtime");
        drop(source);
        let mut live =
            history::HistoryRuntime::open(live_directory).expect("open restore live runtime");
        let prepared = live
            .prepare_restore_source(&source_directory.join("history.sqlite3"))
            .expect("prepare managed restore");
        let history::PreparedRestoreResult::Prepared { token, .. } = prepared else {
            panic!("fixture restore must be prepared");
        };
        let state = HistoryRuntimeState::new(live);

        execute_history_operation(state.clone(), move |runtime| {
            runtime.commit_restore_token(&token).map(|_| ())
        })
        .expect("commit through managed runtime route");
        execute_history_operation(state.clone(), |runtime| {
            runtime.with_connection(|connection| history::get_storage_stats(connection))
        })
        .expect("reopened connection remains usable");

        drop(state);
        fs::remove_dir_all(root).expect("remove restore lane directory");
    }

    #[test]
    fn every_history_ipc_is_async_registered_and_routes_through_spawn_blocking() {
        let source = include_str!("lib.rs");
        let command_source = source
            .split_once("const HISTORY_RUNTIME_UNAVAILABLE")
            .expect("history runtime source")
            .1
            .split_once("fn log_paste_failure")
            .expect("history command source")
            .0;
        let handler_source = source
            .split_once(".invoke_handler(tauri::generate_handler![")
            .expect("invoke handler source")
            .1
            .split_once("])\n        .build(")
            .expect("invoke handler end")
            .0;
        let setup_source = source
            .split_once(".setup(move |app| {")
            .expect("setup source")
            .1
            .split_once("        .on_window_event(")
            .expect("setup end")
            .0;
        let commands = [
            "load_clipboard_history",
            "apply_history_mutation",
            "query_clipboard_history",
            "get_clip_payload",
            "get_clip_thumbnail",
            "detect_clip_qr",
            "get_storage_stats",
            "clear_ordinary_history",
            "compact_history_database",
            "create_history_backup",
            "prepare_history_restore",
            "commit_history_restore",
            "discard_history_restore",
            "get_history_health",
            "list_history_collections",
            "create_history_collection",
            "rename_history_collection",
            "delete_history_collection",
            "save_history_snippet",
            "apply_history_batch",
        ];
        for command in commands {
            let body = command_source
                .split_once(&format!("async fn {command}("))
                .unwrap_or_else(|| panic!("{command} must remain async"))
                .1
                .split_once("\n}\n")
                .unwrap_or_else(|| panic!("{command} must keep a bounded body"))
                .0;
            assert!(
                body.contains("run_history_operation("),
                "{command} must route through the shared blocking lane"
            );
            assert!(
                handler_source.contains(&format!("            {command},")),
                "{command} must remain registered"
            );
        }
        assert!(command_source.contains("tauri::async_runtime::spawn_blocking"));
        assert!(!command_source.contains("fn open_history_database(app:"));
        assert!(command_source.contains("runtime.commit_restore_token(&token)"));
        assert_eq!(
            setup_source
                .matches("start_history_maintenance(&history_state)")
                .count(),
            1
        );
    }

    #[test]
    fn native_ocr_commands_reserve_capacity_before_history_or_blob_work() {
        let source = include_str!("lib.rs");
        let recognize = source
            .split_once("async fn recognize_clip_image_inner(")
            .expect("recognize command source")
            .1
            .split_once("async fn mark_clip_ocr_failed_inner(")
            .expect("recognize command end")
            .0;
        let reserve = recognize
            .find("ocr_state.try_reserve()")
            .expect("recognize must reserve a bounded command permit");
        let history_lane = recognize
            .find("run_history_operation(")
            .expect("recognize must enter the history lane");
        let blob_load = recognize
            .find("history::load_stored_ocr_image")
            .expect("recognize must load the stored image");
        assert!(reserve < history_lane && reserve < blob_load);
        assert!(recognize.contains("submit_reserved(command_permit, png)"));
        let stored_decode = recognize
            .split_once("history::StoredOcrImage::Decode =>")
            .expect("stored decode branch")
            .1
            .split_once("history::StoredOcrImage::Oversized =>")
            .expect("stored decode branch end")
            .0;
        assert!(stored_decode.contains("apply_native_ocr_patch("));
        assert!(stored_decode.contains("\"failed\""));

        let mark_failed = source
            .split_once("async fn mark_clip_ocr_failed_inner(")
            .expect("failure command source")
            .1
            .split_once("#[tauri::command]\nasync fn recognize_clip_image(")
            .expect("failure command end")
            .0;
        assert!(
            mark_failed
                .find("ocr_state.try_reserve()")
                .expect("failure patch must reserve capacity")
                < mark_failed
                    .find("apply_native_ocr_patch(")
                    .expect("failure patch database call")
        );
    }

    #[test]
    fn snapshot_signatures_are_stable_and_kind_sensitive() {
        let first = ClipboardSnapshot::Text("QuickPaste".into());
        let same = ClipboardSnapshot::Text("QuickPaste".into());
        let different = ClipboardSnapshot::Text("quickpaste".into());

        assert_eq!(snapshot_signature(&first), snapshot_signature(&same));
        assert_ne!(snapshot_signature(&first), snapshot_signature(&different));
    }

    #[test]
    fn rich_and_file_packages_participate_in_snapshot_signatures() {
        let rich = ClipboardSnapshot::Package(clipboard_formats::FormatPackage {
            plain_text: Some("same plain".into()),
            html: Some("<b>same plain</b>".into()),
            ..clipboard_formats::FormatPackage::default()
        });
        let different_html = ClipboardSnapshot::Package(clipboard_formats::FormatPackage {
            plain_text: Some("same plain".into()),
            html: Some("<i>same plain</i>".into()),
            ..clipboard_formats::FormatPackage::default()
        });

        assert_ne!(
            snapshot_signature(&rich),
            snapshot_signature(&different_html)
        );
    }

    #[test]
    fn a_new_windows_sequence_is_not_deduplicated_only_because_content_matches() {
        assert!(should_capture_snapshot(Some(42), Some(7), 7));
        assert!(!should_capture_snapshot(None, Some(7), 7));
        assert!(should_capture_snapshot(None, Some(7), 8));
    }

    #[test]
    fn an_exact_internal_clipboard_write_is_consumed_once() {
        let writes = InternalClipboardWrites::default();
        let snapshot = ClipboardSnapshot::Text("由 QuickPaste 写入".into());
        let signature = writes.begin(&snapshot);
        writes.commit(signature, Some(88));

        assert!(writes.consume(Some(88), signature));
        assert!(!writes.consume(Some(88), signature));
    }

    #[test]
    fn legacy_plain_writes_match_the_windows_plain_format_package_once() {
        let writes = InternalClipboardWrites::default();
        let text = ClipboardSnapshot::Text("由 QuickPaste 写入".into());
        let package = ClipboardSnapshot::Package(clipboard_formats::FormatPackage {
            plain_text: Some("由 QuickPaste 写入".into()),
            ..clipboard_formats::FormatPackage::default()
        });
        let signature = writes.begin(&text);
        writes.commit(signature, Some(89));

        assert_eq!(signature, snapshot_signature(&package));
        assert!(writes.consume(Some(89), snapshot_signature(&package)));
        assert!(!writes.consume(Some(90), snapshot_signature(&package)));
    }

    #[test]
    fn an_internal_format_package_is_consumed_once_then_the_same_external_content_is_visible() {
        let writes = InternalClipboardWrites::default();
        let snapshot = ClipboardSnapshot::Package(clipboard_formats::FormatPackage {
            plain_text: Some("由 QuickPaste 写入".into()),
            html: Some("<b>由 QuickPaste 写入</b>".into()),
            ..clipboard_formats::FormatPackage::default()
        });
        let signature = writes.begin(&snapshot);
        writes.commit(signature, Some(91));

        assert!(writes.consume(Some(91), signature));
        assert!(!writes.consume(Some(92), signature));
    }

    #[test]
    fn a_suppressed_observation_retires_only_the_pending_write_it_can_follow() {
        let writes = InternalClipboardWrites::default();
        let snapshot = ClipboardSnapshot::Text("本轮内部写入".into());
        let signature = writes.begin(&snapshot);
        writes.commit(signature, Some(u32::MAX as u64));

        assert!(writes.take_observed(Some(u32::MAX as u64 - 1)).is_none());
        assert!(writes.take_observed(None).is_none());
        assert!(writes.take_observed(Some(1)).is_some());
        assert!(!writes.consume(Some(2), signature));
        assert!(should_capture_snapshot(Some(2), Some(signature), signature));
    }

    #[test]
    fn package_payloads_keep_rich_formats_and_ordered_file_metadata() {
        let rich = snapshot_payload(
            ClipboardSnapshot::Package(clipboard_formats::FormatPackage {
                plain_text: Some("富文本".into()),
                html: Some("<b>富文本</b>".into()),
                rtf: Some(br"{\rtf1 rich}".to_vec()),
                ..clipboard_formats::FormatPackage::default()
            }),
            None,
        )
        .expect("rich payload");
        assert_eq!(rich.kind, "text");
        assert_eq!(
            rich.formats,
            vec![
                clipboard_formats::ClipboardFormatKind::Text,
                clipboard_formats::ClipboardFormatKind::Html,
                clipboard_formats::ClipboardFormatKind::Rtf,
            ]
        );
        assert_eq!(rich.html.as_deref(), Some("<b>富文本</b>"));
        assert!(rich.rtf_base64.is_some());

        let files = clipboard_formats::prepare_file_package(&[
            "C:\\Fixtures\\first.txt".into(),
            "C:\\Fixtures\\folder".into(),
        ])
        .expect("valid file paths");
        let files =
            snapshot_payload(ClipboardSnapshot::Package(files), None).expect("file payload");
        let json = serde_json::to_value(files).expect("serialize file payload");
        assert_eq!(json["kind"], "file");
        assert_eq!(json["formats"], serde_json::json!(["files"]));
        assert_eq!(json["files"][0]["path"], "C:\\Fixtures\\first.txt");
        assert!(json["files"][0].get("existsAtCapture").is_none());
        assert!(json["files"][0].get("exists").is_some());
    }

    #[test]
    fn internal_write_commits_the_written_sequence_and_cancels_on_failure() {
        let snapshot = ClipboardSnapshot::Text("plain".into());
        let writes = InternalClipboardWrites::default();
        let signature = snapshot_signature(&snapshot);

        assert_eq!(
            write_internal_clipboard(&writes, &snapshot, || Ok(Some(101))),
            Ok(Some(101))
        );
        assert!(writes.consume(Some(101), signature));
        assert_eq!(
            write_internal_clipboard(&writes, &snapshot, || Err("write failed".into())),
            Err("write failed".into())
        );
        assert!(!writes.consume(Some(102), signature));
    }

    #[test]
    fn internal_write_tolerates_later_sequences_and_is_consumed_once() {
        let snapshot = ClipboardSnapshot::Text("plain".into());
        let writes = InternalClipboardWrites::default();
        let signature = writes.begin(&snapshot);
        writes.commit(signature, Some(10));

        assert!(!writes.consume(Some(9), signature));
        assert!(writes.consume(Some(11), signature));
        assert!(!writes.consume(Some(12), signature));

        let signature = writes.begin(&snapshot);
        writes.commit(signature, Some(11));
        assert!(!writes.consume(Some(12), signature.wrapping_add(1)));
        assert!(!writes.consume(Some(13), signature));

        let signature = writes.begin(&snapshot);
        writes.commit(signature, Some(u64::from(u32::MAX)));
        assert!(writes.consume(Some(1), signature));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn file_copy_checks_the_current_source_on_disk() {
        let directory = std::env::temp_dir();
        let existing = directory.join(format!("quickpaste-copy-source-{}.tmp", std::process::id()));
        fs::write(&existing, b"synthetic fixture").unwrap();
        let paths = [existing.to_string_lossy().into_owned()];
        assert_eq!(check_file_copy_sources(&paths), Ok(()));
        fs::remove_file(existing).unwrap();
        assert_eq!(
            check_file_copy_sources(&paths),
            Err(FILE_COPY_SOURCE_MISSING.into())
        );
    }

    #[test]
    fn image_payload_is_encoded_as_png_data_url() {
        let payload = snapshot_payload(
            ClipboardSnapshot::Image {
                width: 1,
                height: 1,
                bytes: vec![77, 111, 206, 255],
                png_bytes: None,
                omitted_formats: Vec::new(),
            },
            Some(SourceAppIdentity {
                name: "截图工具".into(),
                icon: Some("data:image/png;base64,source-icon".into()),
            }),
        )
        .expect("valid image payload");

        assert_eq!(payload.kind, "image");
        assert!(payload.content.starts_with("data:image/png;base64,"));
        assert_eq!(payload.width, Some(1));
        assert_eq!(
            payload.image_hash.as_deref(),
            Some("bb56ccebcec59e12ecff6f26f69eb98418b0402726e4086c3235e9cdc1d282bc")
        );
        assert_eq!(
            image_capture_hash(1, 1, &[77, 111, 206, 255]).as_deref(),
            payload.image_hash.as_deref()
        );
        assert_eq!(payload.source_app, "截图工具");
        assert_eq!(
            payload.source_app_icon.as_deref(),
            Some("data:image/png;base64,source-icon")
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn oversized_or_malformed_rgba_never_reaches_png_base64_or_ipc_payloads() {
        let oversized_dimension = complete_windows_image_fallback(
            clipboard_formats::FormatPackage::default(),
            Some(71),
            ClipboardReadAttempt::Captured {
                snapshot: ClipboardSnapshot::Image {
                    width: 8_193,
                    height: 1,
                    bytes: vec![0; 8_193 * 4],
                    png_bytes: None,
                    omitted_formats: Vec::new(),
                },
                sequence: None,
            },
            Some(71),
        );
        assert!(matches!(
            oversized_dimension,
            ClipboardReadAttempt::Ignored { package, sequence: Some(71) }
                if package.omitted_formats
                    == vec![clipboard_formats::ClipboardFormatKind::Image]
        ));

        let omitted = clipboard_formats::FormatPackage {
            omitted_formats: vec![clipboard_formats::ClipboardFormatKind::Image],
            ..clipboard_formats::FormatPackage::default()
        };
        assert!(!clipboard_package_allows_image_fallback(&omitted));
        assert!(snapshot_payload(
            ClipboardSnapshot::Image {
                width: usize::MAX,
                height: 2,
                bytes: Vec::new(),
                png_bytes: None,
                omitted_formats: Vec::new(),
            },
            None,
        )
        .is_none());
    }

    #[test]
    fn native_ocr_results_have_closed_content_free_error_and_terminal_shapes() {
        let cases = [
            (
                OcrCommandResult::Applied {
                    ocr_status: "completed",
                    ocr_text: Some("line\r\ntext".into()),
                },
                serde_json::json!({
                    "status": "applied",
                    "ocrStatus": "completed",
                    "ocrText": "line\r\ntext"
                }),
            ),
            (
                OcrCommandResult::Applied {
                    ocr_status: "oversized",
                    ocr_text: None,
                },
                serde_json::json!({"status": "applied", "ocrStatus": "oversized"}),
            ),
            (
                OcrCommandResult::Stale {},
                serde_json::json!({"status": "stale"}),
            ),
            (
                OcrCommandResult::Error {
                    reason: OcrErrorReason::QueueFull,
                },
                serde_json::json!({"status": "error", "reason": "queueFull"}),
            ),
        ];
        for (actual, expected) in cases {
            assert_eq!(
                serde_json::to_value(actual).expect("serialize OCR result"),
                expected
            );
        }
    }

    #[test]
    fn deterministic_ocr_failures_become_terminal_failed_patches() {
        assert_eq!(
            terminal_ocr_patch(Ok(ocr::OcrOutcome::Completed("text".into()))),
            ("completed", Some("text".into()))
        );
        assert_eq!(
            terminal_ocr_patch(Ok(ocr::OcrOutcome::Unavailable)),
            ("unavailable", None)
        );
        assert_eq!(
            terminal_ocr_patch(Ok(ocr::OcrOutcome::Oversized)),
            ("oversized", None)
        );
        for failure in [ocr::OcrFailure::Decode, ocr::OcrFailure::Winrt] {
            assert_eq!(terminal_ocr_patch(Err(failure)), ("failed", None));
        }
        assert_eq!(
            terminal_ocr_patch(Err(ocr::OcrFailure::Oversized)),
            ("oversized", None)
        );
    }

    #[test]
    fn captured_images_keep_their_original_dimensions_for_paste_back() {
        let width = 3_001_usize;
        let height = 2_usize;
        let data_url = image_data_url(width, height, vec![255; width * height * 4])
            .expect("valid full-resolution image");
        let encoded = data_url
            .strip_prefix("data:image/png;base64,")
            .expect("PNG data URL");
        let png = STANDARD.decode(encoded).expect("base64 payload");
        let decoded = image::load_from_memory(&png).expect("encoded PNG");

        assert_eq!(
            (decoded.width(), decoded.height()),
            (width as u32, height as u32)
        );
    }

    #[test]
    fn source_app_icon_payloads_use_camel_case_and_clear_without_stale_icon() {
        let captured = CapturedClipboardPayload {
            kind: "text",
            content: "hello".into(),
            captured_at: "2026-07-19T00:00:00.000Z".into(),
            source_app: "Notepad".into(),
            source_app_icon: Some("data:image/png;base64,captured".into()),
            width: None,
            height: None,
            image_hash: None,
            formats: vec![clipboard_formats::ClipboardFormatKind::Text],
            html: None,
            rtf_base64: None,
            files: Vec::new(),
            omitted_formats: Vec::new(),
        };
        let target = PasteTargetPayload {
            session_id: 7,
            source_app: "Notepad".into(),
            source_app_icon: Some("data:image/png;base64,target".into()),
            elevated: false,
        };
        let invocation = QuickPanelInvocationPayload {
            session_id: 7,
            source_app: "Notepad".into(),
            source_app_icon: Some("data:image/png;base64,invocation".into()),
            elevated: false,
        };

        for payload in [
            serde_json::to_value(captured).expect("serialize captured payload"),
            serde_json::to_value(target).expect("serialize target payload"),
            serde_json::to_value(invocation).expect("serialize invocation payload"),
        ] {
            assert!(payload.get("sourceAppIcon").is_some());
            assert!(payload.get("source_app_icon").is_none());
        }

        let cleared = cleared_paste_target_payload(8);
        assert_eq!(cleared.source_app_icon, None);
        let cleared_json = serde_json::to_value(cleared).expect("serialize cleared payload");
        assert!(cleared_json.get("sourceAppIcon").is_none());
    }

    #[test]
    fn clipboard_source_keeps_name_and_icon_from_the_same_identity() {
        let clipboard_owner = SourceAppIdentity {
            name: "Owner".into(),
            icon: Some("owner-icon".into()),
        };
        let foreground = SourceAppIdentity {
            name: "Foreground".into(),
            icon: Some("foreground-icon".into()),
        };

        let mut foreground_evaluated = false;
        assert_eq!(
            choose_clipboard_source(Some(clipboard_owner.clone()), || {
                foreground_evaluated = true;
                Some(foreground)
            }),
            Some(clipboard_owner)
        );
        assert!(
            !foreground_evaluated,
            "clipboard owner hit must skip lazy foreground query"
        );
    }

    #[test]
    fn app_icon_cache_keeps_hits_and_misses_with_a_bounded_capacity() {
        assert_eq!(APP_ICON_CACHE_CAPACITY, 256);
        let mut cache = AppIconCache::new(2);
        cache.insert("c:\\apps\\one.exe".into(), Some("one-icon".into()));
        cache.insert("c:\\apps\\missing.exe".into(), None);

        assert_eq!(
            cache.get("c:\\apps\\one.exe"),
            Some(Some("one-icon".into()))
        );
        assert_eq!(cache.get("c:\\apps\\missing.exe"), Some(None));

        cache.insert("c:\\apps\\one.exe".into(), None);
        assert_eq!(
            cache.get("c:\\apps\\one.exe"),
            Some(Some("one-icon".into()))
        );

        cache.insert("c:\\apps\\three.exe".into(), Some("three-icon".into()));
        assert_eq!(cache.get("c:\\apps\\one.exe"), None);
        assert_eq!(cache.len(), 2);
    }

    #[test]
    fn app_icon_png_encoding_is_always_64_square_and_rejects_invalid_rgba() {
        assert!(app_icon_png_data_url(0, 1, vec![]).is_none());
        assert!(app_icon_png_data_url(1, 1, vec![1, 2, 3]).is_none());
        assert!(app_icon_png_data_url(1, 1, vec![1, 2, 3, 0]).is_none());

        let data_url =
            app_icon_png_data_url(1, 1, vec![77, 111, 206, 128]).expect("valid icon data URL");
        let png = STANDARD
            .decode(
                data_url
                    .strip_prefix("data:image/png;base64,")
                    .expect("PNG data URL prefix"),
            )
            .expect("base64 PNG");

        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
        assert_eq!(u32::from_be_bytes(png[16..20].try_into().unwrap()), 64);
        assert_eq!(u32::from_be_bytes(png[20..24].try_into().unwrap()), 64);
        let decoded = image::load_from_memory_with_format(&png, ImageFormat::Png)
            .expect("decode generated PNG")
            .to_rgba8();
        assert_eq!(decoded.get_pixel(0, 0).0, [77, 111, 206, 128]);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_shell_extracts_current_executable_icon_as_64_png() {
        let executable = std::env::current_exe().expect("current test executable");
        let started_at = Instant::now();
        let data_url = extract_app_icon(&executable).expect("extract current executable icon");
        let elapsed = started_at.elapsed();
        let png = STANDARD
            .decode(
                data_url
                    .strip_prefix("data:image/png;base64,")
                    .expect("safe PNG data URL prefix"),
            )
            .expect("base64 PNG");
        let decoded = image::load_from_memory_with_format(&png, ImageFormat::Png)
            .expect("decode extracted PNG")
            .to_rgba8();

        assert_eq!(decoded.dimensions(), (APP_ICON_SIZE, APP_ICON_SIZE));
        assert!(decoded.pixels().any(|pixel| pixel[3] != 0));
        eprintln!("首次 Shell/WIC 图标提取耗时: {elapsed:?}");
    }

    #[test]
    fn paste_target_is_consumed_after_one_activation() {
        let target = PasteTarget::default();
        target.remember(4242);

        assert_eq!(target.take(), Some(4242));
        assert_eq!(target.take(), None);
    }

    #[test]
    fn paste_target_remembers_the_exact_focused_child_window() {
        let target = PasteTarget::default();
        target.remember_with_pid_and_focus(4242, 777, Some(4343));

        let identity = target.snapshot().expect("paste target should exist");
        assert_eq!(identity.window_handle, 4242);
        assert_eq!(identity.process_id, 777);
        assert_eq!(identity.focus_window_handle, Some(4343));
    }

    #[test]
    fn pinned_success_keeps_the_same_target_for_continuous_paste() {
        let target = PasteTarget::default();
        target.remember(4242);

        assert!(target.snapshot().is_some());

        let second = target
            .snapshot()
            .expect("successful pinned paste should keep its target");
        assert_eq!(second.window_handle, 4242);
    }

    #[test]
    fn pinned_attempt_keeps_its_target_until_a_new_foreground_window_is_observed() {
        let target = PasteTarget::default();
        target.remember(4242);
        let first = target.snapshot().unwrap();
        assert_eq!(target.snapshot().unwrap().window_handle, 4242);

        let next = PasteTargetIdentity {
            window_handle: 8484,
            captured_at: first.captured_at + Duration::from_millis(1),
            ..first.clone()
        };
        assert!(target.refresh_if_newer(&next));
        assert!(!target.refresh_if_newer(&first));
        assert_eq!(target.snapshot().unwrap().window_handle, 8484);
    }

    #[test]
    fn taskbar_and_desktop_surfaces_are_not_external_paste_targets() {
        assert!(is_shell_surface("Shell_TrayWnd"));
        assert!(is_shell_surface("NotifyIconOverflowWindow"));
        assert!(!is_shell_surface("CabinetWClass"));
    }

    #[test]
    fn unpinned_target_remains_available_until_its_panel_hides() {
        let target = PasteTarget::default();
        target.remember(4242);
        let snapshot = target.snapshot().unwrap();

        assert!(!should_hide_panel_for_paste(
            WindowMode::Quick,
            false,
            false
        ));
        assert!(!should_hide_panel_for_paste(WindowMode::Quick, true, true));
        assert!(!should_hide_panel_for_paste(
            WindowMode::Library,
            false,
            true
        ));
        assert!(should_hide_panel_for_paste(WindowMode::Quick, false, true));
        assert!(target.snapshot().is_some());
        assert!(target.clear_if_current(&snapshot));
        assert!(target.snapshot().is_none());
    }

    #[test]
    fn paste_target_age_does_not_invalidate_a_live_window_or_accept_a_reused_handle() {
        let now = Instant::now();
        let old = now.checked_sub(Duration::from_secs(600)).unwrap_or(now);
        let target = PasteTargetIdentity {
            window_handle: 4242,
            focus_window_handle: None,
            process_id: 777,
            captured_at: old,
        };
        assert!(paste_target_matches_live_window(&target, Some(777)));
        assert!(!paste_target_matches_live_window(&target, Some(888)));
        assert!(!paste_target_matches_live_window(&target, None));
    }

    #[test]
    fn completing_an_old_activation_does_not_clear_a_new_target() {
        let target = PasteTarget::default();
        target.remember(4242);
        let old_identity = target.snapshot().expect("first target should exist");
        target.remember(8484);

        assert!(!target.clear_if_current(&old_identity));
        assert_eq!(
            target
                .snapshot()
                .expect("new target should remain")
                .window_handle,
            8484
        );
    }

    #[test]
    fn sensitive_app_exclusions_ignore_case_and_whitespace() {
        let exclusions = CaptureExclusions::default();
        exclusions.replace(vec![" 1Password ".into(), "Bitwarden".into()]);

        assert!(exclusions.contains("1password"));
        assert!(exclusions.contains("BITWARDEN"));
        assert!(!exclusions.contains("Microsoft Word"));
    }

    #[test]
    fn clipboard_owner_wins_over_a_later_foreground_window() {
        let owner = SourceAppIdentity {
            name: "1Password".into(),
            icon: Some("owner-icon".into()),
        };
        let foreground = SourceAppIdentity {
            name: "Notepad".into(),
            icon: Some("foreground-icon".into()),
        };
        assert_eq!(
            choose_clipboard_source(Some(owner.clone()), || Some(foreground.clone())),
            Some(owner)
        );
        assert_eq!(
            choose_clipboard_source(None, || Some(foreground.clone())),
            Some(foreground)
        );
    }

    #[test]
    fn windows_process_names_are_presented_as_friendly_sources() {
        assert_eq!(
            friendly_app_name(r"C:\Program Files\Microsoft Office\WINWORD.EXE"),
            "Microsoft Word"
        );
        assert_eq!(
            friendly_app_name(r"C:\Windows\System32\notepad.exe"),
            "Notepad"
        );
        assert_eq!(
            friendly_app_name(r"C:\Tools\custom-editor.exe"),
            "custom-editor"
        );
    }

    #[test]
    fn own_window_is_never_presented_as_the_paste_destination() {
        assert_eq!(paste_target_label(Some("QuickPaste".into())), "");
        assert_eq!(paste_target_label(Some("mypaste".into())), "");
        assert_eq!(paste_target_label(Some("Notepad".into())), "Notepad");
    }

    #[test]
    fn configured_shortcuts_require_a_primary_modifier() {
        assert!(parse_configured_shortcut("Ctrl+Alt+K").is_ok());
        assert!(parse_configured_shortcut("Ctrl+Shift+V").is_ok());
        assert!(parse_configured_shortcut("Ctrl+C").is_err());
        assert!(parse_configured_shortcut("Ctrl+V").is_err());
        assert!(parse_configured_shortcut("Alt+V").is_err());
        assert!(parse_configured_shortcut("Alt+Space").is_err());
        assert!(parse_configured_shortcut("Alt+Tab").is_err());
        assert!(parse_configured_shortcut("Ctrl+Escape").is_err());
        assert!(parse_configured_shortcut("Shift+V").is_err());
        assert!(parse_configured_shortcut("V").is_err());
    }

    #[test]
    fn shortcut_registration_recovers_a_missing_current_registration() {
        assert_eq!(
            shortcut_update_plan("Ctrl+Shift+V", "Ctrl+Shift+V", false),
            ShortcutUpdatePlan::RegisterOnly
        );
        assert_eq!(
            shortcut_update_plan("Ctrl+Shift+V", "Ctrl+Shift+V", true),
            ShortcutUpdatePlan::AlreadyRegistered
        );
        assert_eq!(
            shortcut_update_plan("Ctrl+Shift+V", "Alt+Space", true),
            ShortcutUpdatePlan::Replace
        );
        assert_eq!(
            shortcut_update_plan("Ctrl+Shift+V", "Alt+Space", false),
            ShortcutUpdatePlan::RegisterOnly
        );
    }

    #[test]
    fn shortcut_replacement_registers_new_before_unregistering_old() {
        assert_eq!(
            shortcut_update_steps(ShortcutUpdatePlan::Replace),
            vec![
                ShortcutUpdateStep::RegisterNext,
                ShortcutUpdateStep::UnregisterPrevious,
                ShortcutUpdateStep::CommitNext,
            ]
        );
    }

    #[test]
    fn foreground_target_rejects_own_window_and_own_process() {
        assert!(!foreground_target_is_eligible(42, 100, 200, Some(42)));
        assert!(!foreground_target_is_eligible(43, 200, 200, Some(42)));
        assert!(foreground_target_is_eligible(43, 100, 200, Some(42)));
    }

    #[test]
    fn cleared_paste_target_event_has_no_stale_destination() {
        let payload = cleared_paste_target_payload(7);
        assert_eq!(payload.session_id, 7);
        assert_eq!(payload.source_app, "");
        assert!(!payload.elevated);
    }

    #[test]
    fn quick_panel_invocation_uses_a_dedicated_event() {
        assert_eq!(QUICK_PANEL_INVOKED_EVENT, "quick-panel://invoked");
        assert_ne!(QUICK_PANEL_INVOKED_EVENT, PASTE_TARGET_EVENT);
    }

    #[test]
    fn modifier_gate_requires_every_physical_modifier_to_be_released() {
        assert!(modifier_states_are_released(&[
            false, false, false, false, false
        ]));
        assert!(!modifier_states_are_released(&[
            false, true, false, false, false
        ]));
    }

    #[test]
    fn partial_ctrl_v_injection_releases_only_keys_we_pressed() {
        assert_eq!(ctrl_v_partial_cleanup_range(0), None);
        assert_eq!(ctrl_v_partial_cleanup_range(1), Some((3, 4)));
        assert_eq!(ctrl_v_partial_cleanup_range(2), Some((2, 4)));
        assert_eq!(ctrl_v_partial_cleanup_range(3), Some((3, 4)));
        assert_eq!(ctrl_v_partial_cleanup_range(4), None);
    }

    #[test]
    fn helper_deadline_is_absolute_and_fail_closed() {
        assert!(helper_deadline_allows_injection(10_001, 10_000));
        assert!(!helper_deadline_allows_injection(10_000, 10_000));
        assert!(!helper_deadline_allows_injection(9_999, 10_000));

        assert!(elevated_helper_request_is_active(10_001, 10_000, false));
        assert!(!elevated_helper_request_is_active(10_001, 10_000, true));
        assert!(!elevated_helper_request_is_active(10_000, 10_000, false));
    }

    #[test]
    fn elevated_helper_allows_only_one_pending_uac_request() {
        let busy = AtomicBool::new(false);
        assert!(try_acquire_elevated_helper_slot(&busy));
        assert!(!try_acquire_elevated_helper_slot(&busy));
        release_elevated_helper_slot(&busy);
        assert!(try_acquire_elevated_helper_slot(&busy));
    }

    #[test]
    fn persistent_main_process_refuses_elevated_or_unknown_integrity() {
        assert!(main_process_startup_allowed(Some(false)));
        assert!(!main_process_startup_allowed(Some(true)));
        assert!(!main_process_startup_allowed(None));
    }

    #[test]
    fn elevated_pipe_request_is_bound_to_the_exact_session() {
        let request = ElevatedPasteRequest {
            window_handle: 4242,
            focus_window_handle: Some(4343),
            process_id: 77,
            deadline_ms: 123456,
            nonce: "00112233445566778899aabbccddeeff".into(),
            clipboard_sequence: 9001,
        };
        let message = elevated_request_message(&request);
        assert_eq!(
            parse_elevated_request_message(&message),
            Some(request.clone())
        );
        assert_eq!(
            elevated_pipe_name(&request.nonce),
            Some(r"\\.\pipe\MyPaste.ElevatedPaste.00112233445566778899aabbccddeeff".into())
        );

        let mut changed = request.clone();
        changed.process_id = 78;
        assert_ne!(parse_elevated_request_message(&message), Some(changed));
        assert!(parse_elevated_request_message(&format!("{message}unexpected\n")).is_none());
        assert!(
            parse_elevated_request_message(&"x".repeat(ELEVATED_REQUEST_MAX_BYTES + 1)).is_none()
        );
        assert!(elevated_pipe_name("../../forged").is_none());
        assert!(clipboard_sequence_matches(9001, Some(9001)));
        assert!(!clipboard_sequence_matches(9001, Some(9002)));
        assert!(!clipboard_sequence_matches(9001, None));
        assert!(clipboard_ready_for_direct_paste(
            Some(41),
            Some(41),
            || panic!("unchanged sequence must not be re-read")
        ));
        assert!(clipboard_ready_for_direct_paste(Some(41), Some(42), || {
            Some(true)
        }));
        assert!(clipboard_ready_for_direct_paste(Some(41), Some(42), || {
            None
        }));
        assert!(!clipboard_ready_for_direct_paste(
            Some(41),
            Some(42),
            || Some(false)
        ));
    }

    #[test]
    fn elevated_pipe_requires_mutual_process_authentication() {
        assert!(elevated_helper_client_is_trusted(41, 41));
        assert!(!elevated_helper_client_is_trusted(40, 41));
        assert!(!elevated_helper_client_is_trusted(0, 0));

        assert!(elevated_helper_server_is_trusted(
            41,
            41,
            99,
            Some(false),
            true
        ));
        assert!(!elevated_helper_server_is_trusted(
            40,
            41,
            99,
            Some(false),
            true
        ));
        assert!(!elevated_helper_server_is_trusted(
            0,
            0,
            99,
            Some(false),
            true
        ));
        assert!(!elevated_helper_server_is_trusted(
            99,
            99,
            99,
            Some(false),
            true
        ));
        assert!(!elevated_helper_server_is_trusted(
            41,
            41,
            99,
            Some(true),
            true
        ));
        assert!(!elevated_helper_server_is_trusted(41, 41, 99, None, true));
        assert!(!elevated_helper_server_is_trusted(
            41,
            41,
            99,
            Some(false),
            false
        ));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn elevated_pipe_transfers_one_bounded_request_to_the_expected_client() {
        use std::{ffi::OsStr, os::windows::ffi::OsStrExt};
        use windows::{
            core::PCWSTR,
            Win32::{
                Foundation::{CloseHandle, GENERIC_READ},
                Storage::FileSystem::{
                    CreateFileW, ReadFile, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_NONE, OPEN_EXISTING,
                    SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT,
                },
                System::{Pipes::WaitNamedPipeW, Threading::GetCurrentProcess},
            },
        };

        let nonce = elevated_request_nonce().expect("system RNG should be available");
        let deadline_ms = unix_time_millis().expect("system clock should be available") + 5_000;
        let request = ElevatedPasteRequest {
            window_handle: 4242,
            focus_window_handle: Some(4343),
            process_id: 77,
            deadline_ms,
            nonce: nonce.clone(),
            clipboard_sequence: 9001,
        };
        let pipe = create_elevated_request_pipe(&nonce).expect("pipe should be created");
        let pipe_name = elevated_pipe_name(&nonce).expect("nonce should form a pipe name");
        let client = thread::spawn(move || {
            let pipe_name_wide = OsStr::new(&pipe_name)
                .encode_wide()
                .chain(Some(0))
                .collect::<Vec<_>>();
            assert!(unsafe { WaitNamedPipeW(PCWSTR(pipe_name_wide.as_ptr()), 5_000) }.as_bool());
            let handle = unsafe {
                CreateFileW(
                    PCWSTR(pipe_name_wide.as_ptr()),
                    GENERIC_READ.0,
                    FILE_SHARE_NONE,
                    None,
                    OPEN_EXISTING,
                    FILE_ATTRIBUTE_NORMAL | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION,
                    None,
                )
            }
            .expect("client should connect");
            let mut bytes = [0_u8; ELEVATED_REQUEST_MAX_BYTES];
            let mut read = 0_u32;
            unsafe { ReadFile(handle, Some(&mut bytes), Some(&mut read), None) }
                .expect("client should receive one request");
            let _ = unsafe { CloseHandle(handle) };
            String::from_utf8(bytes[..read as usize].to_vec()).expect("request should be UTF-8")
        });

        assert!(wait_for_elevated_helper_connection(
            &pipe,
            unsafe { GetCurrentProcess() },
            std::process::id(),
            deadline_ms,
            &AtomicBool::new(false),
        ));
        assert!(write_elevated_request_to_pipe(&pipe, &request));
        let received = client.join().expect("client thread should finish");
        assert_eq!(parse_elevated_request_message(&received), Some(request));
    }

    #[test]
    fn quick_panel_prefers_the_caret_bottom_right_and_flips_at_screen_edges() {
        let work_area = ScreenRect::new(0, 0, 1920, 1040);
        let size = ScreenSize::new(800, 580);

        assert_eq!(
            place_window_near_anchor(ScreenRect::new(600, 180, 602, 204), size, work_area, 12),
            ScreenPoint::new(614, 216)
        );
        assert_eq!(
            place_window_near_anchor(ScreenRect::new(1900, 1000, 1902, 1024), size, work_area, 12),
            ScreenPoint::new(1088, 408)
        );
        assert_eq!(
            place_window_near_anchor(ScreenRect::new(1900, 180, 1902, 204), size, work_area, 12),
            ScreenPoint::new(1088, 216)
        );
        assert_eq!(
            place_window_near_anchor(ScreenRect::new(600, 1000, 602, 1024), size, work_area, 12),
            ScreenPoint::new(614, 408)
        );
    }

    #[test]
    fn quick_panel_positions_the_visible_shell_at_the_requested_gap() {
        let native_work_area = ScreenRect::new(16, 16, 1904, 1024);
        let native_size = ScreenSize::new(800, 580);
        let anchor = ScreenRect::new(600, 180, 602, 204);

        let native_position = place_quick_panel_window(anchor, native_size, native_work_area, 1.0);
        assert_eq!(native_position, ScreenPoint::new(598, 200));
        assert_eq!(
            ScreenPoint::new(native_position.x + 16, native_position.y + 16),
            ScreenPoint::new(anchor.right + 12, anchor.bottom + 12)
        );
    }

    #[test]
    fn quick_panel_uses_compact_size_when_the_standard_shell_would_cover_a_center_anchor() {
        let cases = [
            ("1366x728 at 100%", ScreenSize::new(1366, 728), 1.0_f64),
            ("1920x1040 at 125%", ScreenSize::new(1920, 1040), 1.25_f64),
        ];

        for (case, screen, scale) in cases {
            let margin = (16.0 * scale).round() as i32;
            let work_area = ScreenRect::new(
                margin,
                margin,
                screen.width - margin,
                screen.height - margin,
            );
            let center_x = screen.width / 2;
            let center_y = screen.height / 2;
            let anchor = ScreenRect::new(
                center_x,
                center_y,
                center_x + (2.0 * scale).round() as i32,
                center_y + (24.0 * scale).round() as i32,
            );

            assert_eq!(
                choose_quick_panel_size_dip(anchor, work_area, scale),
                ScreenSize::new(640, 440),
                "{case}"
            );
        }
    }

    #[test]
    fn quick_panel_shrinks_until_the_visible_shell_clears_the_anchor() {
        let cases = [
            ("1366x728 at 150%", ScreenSize::new(1366, 728), 1.5_f64),
            ("1280x680 at 175%", ScreenSize::new(1280, 680), 1.75_f64),
        ];

        for (case, screen, scale) in cases {
            let margin = (16.0 * scale).round() as i32;
            let work_area = ScreenRect::new(
                margin,
                margin,
                screen.width - margin,
                screen.height - margin,
            );
            let anchor = ScreenRect::new(
                screen.width / 2,
                screen.height / 2,
                screen.width / 2 + (2.0 * scale).round() as i32,
                screen.height / 2 + (24.0 * scale).round() as i32,
            );
            let size_dip = choose_quick_panel_size_dip(anchor, work_area, scale);
            let native_size = fit_window_size_to_work_area(size_dip, work_area, scale);
            let native_position = place_quick_panel_window(anchor, native_size, work_area, scale);
            let inset = (QUICK_PANEL_SHELL_INSET_DIP * scale).round() as i32;
            let visible_shell = ScreenRect::new(
                native_position.x + inset,
                native_position.y + inset,
                native_position.x + native_size.width - inset,
                native_position.y + native_size.height - inset,
            );
            let intersects_anchor = visible_shell.left < anchor.right
                && visible_shell.right > anchor.left
                && visible_shell.top < anchor.bottom
                && visible_shell.bottom > anchor.top;

            assert!(
                !intersects_anchor,
                "{case}: visible shell {visible_shell:?} overlaps anchor {anchor:?} at {size_dip:?}"
            );
        }
    }

    #[test]
    fn quick_panel_keeps_standard_size_when_it_can_clear_the_anchor() {
        let cases = [
            (
                "1920x1040 center at 100%",
                ScreenSize::new(1920, 1040),
                1.0_f64,
                false,
            ),
            (
                "1366x728 corner at 100%",
                ScreenSize::new(1366, 728),
                1.0_f64,
                true,
            ),
            (
                "1366x728 corner at 125%",
                ScreenSize::new(1366, 728),
                1.25_f64,
                true,
            ),
            (
                "1366x728 corner at 150%",
                ScreenSize::new(1366, 728),
                1.5_f64,
                true,
            ),
            (
                "1920x1040 corner at 150%",
                ScreenSize::new(1920, 1040),
                1.5_f64,
                true,
            ),
        ];

        for (case, screen, scale, at_corner) in cases {
            let margin = (16.0 * scale).round() as i32;
            let work_area = ScreenRect::new(
                margin,
                margin,
                screen.width - margin,
                screen.height - margin,
            );
            let anchor = if at_corner {
                ScreenRect::new(
                    screen.width - margin - 42,
                    screen.height - margin - 48,
                    screen.width - margin - 40,
                    screen.height - margin - 24,
                )
            } else {
                ScreenRect::new(
                    screen.width / 2,
                    screen.height / 2,
                    screen.width / 2 + 2,
                    screen.height / 2 + 24,
                )
            };

            assert_eq!(
                choose_quick_panel_size_dip(anchor, work_area, scale),
                ScreenSize::new(800, 580),
                "{case}"
            );
        }
    }

    #[test]
    fn caret_monitor_probe_stays_inside_the_caret_at_display_seams() {
        assert_eq!(
            anchor_monitor_point(ScreenRect::new(-2, 100, 0, 124), None),
            ScreenPoint::new(-1, 112)
        );
        assert_eq!(
            anchor_monitor_point(
                ScreenRect::new(0, 100, 0, 124),
                Some(ScreenPoint::new(-800, 500))
            ),
            ScreenPoint::new(-1, 112)
        );
        assert_eq!(
            anchor_monitor_point(
                ScreenRect::new(0, 100, 0, 124),
                Some(ScreenPoint::new(800, 500))
            ),
            ScreenPoint::new(0, 112)
        );
    }

    #[test]
    fn quick_panel_geometry_covers_all_supported_dpi_and_taskbar_edges() {
        let scales = [1.0_f64, 1.25, 1.5, 1.75, 2.0, 2.25, 2.5];
        let taskbar_edges = ["top", "right", "bottom", "left"];

        for scale in scales {
            let screen_width = (1920.0 * scale).round() as i32;
            let screen_height = (1080.0 * scale).round() as i32;
            let taskbar = (40.0 * scale).round() as i32;
            let margin = (16.0 * scale).round() as i32;

            for edge in taskbar_edges {
                let native_work = match edge {
                    "top" => ScreenRect::new(0, taskbar, screen_width, screen_height),
                    "right" => ScreenRect::new(0, 0, screen_width - taskbar, screen_height),
                    "bottom" => ScreenRect::new(0, 0, screen_width, screen_height - taskbar),
                    "left" => ScreenRect::new(taskbar, 0, screen_width, screen_height),
                    _ => unreachable!(),
                };
                let work = ScreenRect::new(
                    native_work.left + margin,
                    native_work.top + margin,
                    native_work.right - margin,
                    native_work.bottom - margin,
                );
                let center_x = work.left + (work.right - work.left) / 2;
                let center_y = work.top + (work.bottom - work.top) / 2;
                let anchor = ScreenRect::new(
                    center_x,
                    center_y,
                    center_x + (2.0 * scale).round() as i32,
                    center_y + (24.0 * scale).round() as i32,
                );

                let size_dip = choose_quick_panel_size_dip(anchor, work, scale);
                let native_size = fit_window_size_to_work_area(size_dip, work, scale);
                let position = place_quick_panel_window(anchor, native_size, work, scale);
                let case = format!("scale={scale}, taskbar={edge}");

                assert!(native_size.width >= 1 && native_size.height >= 1, "{case}");
                assert!(
                    position.x >= work.left && position.y >= work.top,
                    "{case}: {position:?}"
                );
                assert!(
                    position.x + native_size.width <= work.right,
                    "{case}: {position:?} {native_size:?}"
                );
                assert!(
                    position.y + native_size.height <= work.bottom,
                    "{case}: {position:?} {native_size:?}"
                );
                assert!(
                    quick_panel_can_clear_anchor(anchor, native_size, work, scale),
                    "{case}"
                );

                let requested_inset = (QUICK_PANEL_SHELL_INSET_DIP * scale).round() as i32;
                let inset_x = requested_inset.clamp(0, ((native_size.width - 1) / 2).max(0));
                let inset_y = requested_inset.clamp(0, ((native_size.height - 1) / 2).max(0));
                let shell = ScreenRect::new(
                    position.x + inset_x,
                    position.y + inset_y,
                    position.x + native_size.width - inset_x,
                    position.y + native_size.height - inset_y,
                );
                assert!(
                    shell.left >= native_work.left && shell.top >= native_work.top,
                    "{case}: {shell:?}"
                );
                assert!(
                    shell.right <= native_work.right && shell.bottom <= native_work.bottom,
                    "{case}: {shell:?}"
                );
                let overlaps = shell.left < anchor.right
                    && shell.right > anchor.left
                    && shell.top < anchor.bottom
                    && shell.bottom > anchor.top;
                assert!(!overlaps, "{case}: shell={shell:?}, anchor={anchor:?}");
            }
        }
    }

    #[test]
    fn quick_panel_geometry_is_bounded_in_small_work_areas_at_all_supported_dpi() {
        for scale in [1.0_f64, 1.25, 1.5, 1.75, 2.0, 2.25, 2.5] {
            let left = (-80.0 * scale).round() as i32;
            let top = (24.0 * scale).round() as i32;
            let width = (520.0 * scale).round() as i32;
            let height = (360.0 * scale).round() as i32;
            let work = ScreenRect::new(left, top, left + width, top + height);
            let anchor = ScreenRect::new(
                left + width / 2,
                top + height / 2,
                left + width / 2 + (2.0 * scale).round() as i32,
                top + height / 2 + (24.0 * scale).round() as i32,
            );
            let size_dip = choose_quick_panel_size_dip(anchor, work, scale);
            let native_size = fit_window_size_to_work_area(size_dip, work, scale);
            let position = place_quick_panel_window(anchor, native_size, work, scale);
            let case = format!("small work area at {scale}");

            assert!(
                (1..=width).contains(&native_size.width),
                "{case}: {native_size:?}"
            );
            assert!(
                (1..=height).contains(&native_size.height),
                "{case}: {native_size:?}"
            );
            assert!(
                (work.left..=work.right - native_size.width).contains(&position.x),
                "{case}: {position:?}"
            );
            assert!(
                (work.top..=work.bottom - native_size.height).contains(&position.y),
                "{case}: {position:?}"
            );
        }
    }

    #[test]
    fn cross_display_anchor_wins_over_cursor_and_selects_the_anchor_monitor() {
        let caret_on_left_seam = ScreenRect::new(-2, 420, 0, 444);
        let cursor_on_right = ScreenPoint::new(960, 540);
        let anchor = choose_popup_anchor(Some(caret_on_left_seam), Some(cursor_on_right)).unwrap();
        assert_eq!(anchor, caret_on_left_seam);
        assert_eq!(
            anchor_monitor_point(anchor, Some(ScreenPoint::new(-1280, 720))),
            ScreenPoint::new(-1, 432),
        );

        let left_work = ScreenRect::new(-2544, 16, -16, 1424);
        let size = fit_window_size_to_work_area(
            choose_quick_panel_size_dip(anchor, left_work, 1.0),
            left_work,
            1.0,
        );
        let position = place_quick_panel_window(anchor, size, left_work, 1.0);
        assert!(position.x >= left_work.left && position.x + size.width <= left_work.right);
        assert!(position.y >= left_work.top && position.y + size.height <= left_work.bottom);

        assert_eq!(
            choose_popup_anchor(Some(ScreenRect::new(0, 0, 0, 0)), Some(cursor_on_right),),
            Some(ScreenRect::from_point(cursor_on_right)),
        );
        assert_eq!(
            anchor_monitor_point(ScreenRect::from_point(cursor_on_right), None),
            cursor_on_right,
        );

        let seam = ScreenRect::new(0, 420, 0, 444);
        assert_eq!(
            anchor_monitor_point(seam, Some(ScreenPoint::new(-1280, 720))).x,
            -1,
        );
        assert_eq!(
            anchor_monitor_point(seam, Some(ScreenPoint::new(960, 540))).x,
            0,
        );
    }

    #[test]
    fn quick_panel_clamps_to_negative_coordinate_work_areas() {
        let work_area = ScreenRect::new(-1920, 40, 0, 1080);
        let size = ScreenSize::new(800, 580);

        assert_eq!(
            place_window_near_anchor(
                ScreenRect::from_point(ScreenPoint::new(-12, 1068)),
                size,
                work_area,
                12
            ),
            ScreenPoint::new(-824, 476)
        );
    }

    #[test]
    fn caret_rect_validation_accepts_zero_width_but_rejects_invalid_geometry() {
        assert!(ScreenRect::new(640, 320, 640, 344).is_valid_caret());
        assert!(!ScreenRect::new(640, 320, 641, 320).is_valid_caret());
        assert!(!ScreenRect::new(640, 344, 641, 320).is_valid_caret());
        assert!(!ScreenRect::new(1_000_000, 320, 1_000_000, 344).is_valid_caret());
        assert!(!ScreenRect::new(i32::MIN, 320, i32::MIN, 344).is_valid_caret());
        assert!(!ScreenRect::new(640, 320, 1_200, 344).is_valid_caret());
        assert!(!ScreenRect::new(640, 320, 641, 1_500).is_valid_caret());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn caret_lookup_does_not_invoke_third_party_accessibility_providers_in_process() {
        let source = include_str!("lib.rs");
        let forbidden_api = ["Accessible", "ObjectFromWindow("].concat();
        let forbidden_interface = ["IAccessible", "::from_raw"].concat();

        assert!(
            !source.contains(&forbidden_api),
            "插入点查询不得把第三方 MSAA/输入法提供程序加载到 QuickPaste 进程"
        );
        assert!(
            !source.contains(&forbidden_interface),
            "插入点查询不得接管第三方 COM 接口的生命周期"
        );
    }

    #[test]
    fn caret_resolution_prefers_gui_thread_and_skips_invalid_candidates() {
        let invalid = ScreenRect::new(10, 10, 10, 10);
        let gui_thread = ScreenRect::new(200, 200, 201, 224);
        let attached = ScreenRect::new(300, 300, 300, 320);

        assert_eq!(
            choose_caret_rect(Some(gui_thread), Some(attached)),
            Some(gui_thread)
        );
        assert_eq!(
            choose_caret_rect(Some(invalid), Some(attached)),
            Some(attached)
        );
        assert_eq!(choose_caret_rect(None, Some(attached)), Some(attached));
    }

    #[test]
    fn quick_panel_auto_hide_policy_respects_webview_and_native_window_focus() {
        assert!(should_auto_hide_quick_panel(
            WindowMode::Quick,
            false,
            false,
            false,
            false
        ));
        assert!(!should_auto_hide_quick_panel(
            WindowMode::Quick,
            false,
            true,
            false,
            false
        ));
        assert!(!should_auto_hide_quick_panel(
            WindowMode::Quick,
            true,
            false,
            false,
            false
        ));
        assert!(!should_auto_hide_quick_panel(
            WindowMode::Library,
            false,
            false,
            false,
            false
        ));
        assert!(!should_auto_hide_quick_panel(
            WindowMode::Quick,
            false,
            false,
            true,
            false
        ));
        assert!(!should_auto_hide_quick_panel(
            WindowMode::Quick,
            false,
            false,
            false,
            true
        ));
    }

    #[test]
    fn quick_panel_focus_loss_checks_the_native_foreground_window_before_hiding() {
        let source = include_str!("lib.rs");
        let window_event_handler = source
            .split_once(".on_window_event(|window, event| {")
            .expect("window event handler")
            .1
            .split_once("        .invoke_handler(")
            .expect("window event handler end")
            .0;

        assert!(window_event_handler.contains("native_window_is_foreground(window)"));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn direct_paste_hands_off_foreground_input_before_injecting_ctrl_v() {
        let source = include_str!("lib.rs");
        let paste_handler = source
            .split_once("fn focus_target_and_send_ctrl_v(")
            .expect("direct paste handler")
            .1
            .split_once("fn paste_into_window(")
            .expect("direct paste handler end")
            .0;

        let attach = paste_handler
            .find("attach_to_foreground_thread()")
            .expect("foreground input handoff");
        let activate = paste_handler
            .find("SetForegroundWindow(target)")
            .expect("target activation");
        let settle = paste_handler
            .find("wait_for_target_activation_settle(")
            .expect("target activation settle");
        let inject = paste_handler
            .find("SendInput(&inputs")
            .expect("Ctrl+V injection");

        assert!(attach < activate);
        assert!(activate < settle);
        assert!(settle < inject);
    }

    #[test]
    fn direct_paste_accepts_the_original_foreground_root_without_a_child_match() {
        let identity = PasteTargetIdentity {
            window_handle: 101,
            focus_window_handle: Some(202),
            process_id: 303,
            captured_at: Instant::now(),
        };
        assert!(foreground_matches_target(&identity, Some(101), Some(303)));
        assert!(!foreground_matches_target(&identity, Some(102), Some(303)));
        assert!(!foreground_matches_target(&identity, Some(101), Some(304)));
        assert!(!foreground_matches_target(&identity, None, None));
    }

    #[test]
    fn elevated_focus_snapshot_must_match_the_exact_child_root_and_process() {
        let identity = PasteTargetIdentity {
            window_handle: 101,
            focus_window_handle: Some(202),
            process_id: 303,
            captured_at: Instant::now(),
        };

        assert!(elevated_focus_snapshot_matches_target(
            &identity,
            202,
            Some(101),
            Some(303)
        ));
        assert!(!elevated_focus_snapshot_matches_target(
            &identity,
            203,
            Some(101),
            Some(303)
        ));
        assert!(!elevated_focus_snapshot_matches_target(
            &identity,
            202,
            Some(102),
            Some(303)
        ));
        assert!(!elevated_focus_snapshot_matches_target(
            &identity,
            202,
            Some(101),
            Some(304)
        ));
    }

    #[test]
    fn paste_focus_snapshot_accepts_the_target_when_no_child_was_captured() {
        let identity = PasteTargetIdentity {
            window_handle: 101,
            focus_window_handle: None,
            process_id: 303,
            captured_at: Instant::now(),
        };

        assert!(elevated_focus_snapshot_matches_target(
            &identity,
            101,
            Some(101),
            Some(303)
        ));
    }

    #[test]
    fn paste_focus_snapshot_accepts_a_renderer_process_within_the_target_root() {
        let identity = PasteTargetIdentity {
            window_handle: 101,
            focus_window_handle: None,
            process_id: 303,
            captured_at: Instant::now(),
        };

        assert!(elevated_focus_snapshot_matches_target(
            &identity,
            202,
            Some(101),
            Some(304)
        ));
    }

    #[test]
    fn repeated_hotkey_toggles_only_a_visible_non_minimized_quick_panel() {
        assert!(should_toggle_quick_panel_on_hotkey(
            WindowMode::Quick,
            true,
            false
        ));
        assert!(!should_toggle_quick_panel_on_hotkey(
            WindowMode::Quick,
            true,
            true
        ));
        assert!(!should_toggle_quick_panel_on_hotkey(
            WindowMode::Quick,
            false,
            false
        ));
        assert!(!should_toggle_quick_panel_on_hotkey(
            WindowMode::Library,
            true,
            false
        ));

        assert_eq!(
            quick_panel_hotkey_action(WindowMode::Quick, true, false),
            QuickPanelHotkeyAction::Hide,
        );
        for (mode, visible, minimized) in [
            (WindowMode::Quick, true, true),
            (WindowMode::Quick, false, false),
            (WindowMode::Library, true, false),
        ] {
            assert_eq!(
                quick_panel_hotkey_action(mode, visible, minimized),
                QuickPanelHotkeyAction::ShowAndSample,
            );
        }
    }

    #[test]
    fn tray_click_shortcut_and_second_launch_share_the_foreground_activation_path() {
        let source = include_str!("lib.rs");
        let single_instance_handler = source
            .split_once(".plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {")
            .expect("single instance handler")
            .1
            .split_once("        }))")
            .expect("single instance handler end")
            .0;
        let shortcut_handler = source
            .split_once(".with_handler(move |app, _shortcut, event| {")
            .expect("shortcut handler")
            .1
            .split_once("                })\n                .build(),")
            .expect("shortcut handler end")
            .0;
        let tray_handler = source
            .split_once(".on_tray_icon_event(|tray, event| {")
            .expect("tray handler")
            .1
            .split_once("                });")
            .expect("tray handler end")
            .0;

        assert!(single_instance_handler.contains("activate_quick_panel_from_foreground("));
        assert!(!single_instance_handler.contains("open_library_from_tray("));
        assert!(shortcut_handler.contains("activate_quick_panel_from_foreground("));
        assert!(tray_handler.contains("activate_quick_panel_from_foreground("));
        assert!(!tray_handler.contains("open_library_from_tray("));
    }

    #[test]
    fn first_frame_acknowledgement_requires_the_current_quick_panel_session() {
        let sessions = CurrentQuickPanelSession::default();
        assert!(!quick_panel_ack_matches_current_session(&sessions, 0));

        let first = sessions.begin();
        assert!(quick_panel_ack_matches_current_session(&sessions, first));

        // 托盘或启动等非采样唤起也会推进全局会话，旧 hotkey 的迟到 rAF 不得入账。
        let second = sessions.begin();
        assert!(!quick_panel_ack_matches_current_session(&sessions, first));
        assert!(quick_panel_ack_matches_current_session(&sessions, second));
    }

    #[test]
    fn popup_anchor_prefers_text_caret_and_falls_back_to_the_pointer_snapshot() {
        let caret = ScreenRect::new(100, 100, 102, 124);
        let pointer = ScreenPoint::new(800, 600);

        assert_eq!(choose_popup_anchor(Some(caret), Some(pointer)), Some(caret));
        assert_eq!(
            choose_popup_anchor(None, Some(pointer)),
            Some(ScreenRect::from_point(pointer))
        );
        assert_eq!(
            choose_popup_anchor(Some(ScreenRect::new(10, 10, 10, 10)), Some(pointer)),
            Some(ScreenRect::from_point(pointer))
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn win32_gui_thread_caret_is_converted_to_physical_screen_coordinates() {
        use windows::{
            core::w,
            Win32::{
                Foundation::HWND,
                UI::WindowsAndMessaging::{
                    CreateCaret, CreateWindowExW, DestroyCaret, DestroyWindow, SetCaretPos,
                    WINDOW_EX_STYLE, WS_POPUP,
                },
            },
        };

        struct NativeCaretWindow(HWND);
        impl Drop for NativeCaretWindow {
            fn drop(&mut self) {
                let _ = unsafe { DestroyCaret() };
                let _ = unsafe { DestroyWindow(self.0) };
            }
        }

        let window = unsafe {
            CreateWindowExW(
                WINDOW_EX_STYLE::default(),
                w!("STATIC"),
                w!("QuickPaste caret test"),
                WS_POPUP,
                120,
                140,
                300,
                200,
                None,
                None,
                None,
                None,
            )
        }
        .expect("the hidden caret test window should be created");
        let _window = NativeCaretWindow(window);
        unsafe { CreateCaret(window, None, 2, 24) }
            .expect("the hidden window should own a native caret");
        unsafe { SetCaretPos(40, 50) }.expect("the native caret should be positioned");

        let rect = caret_rect_from_gui_thread(window.0 as isize)
            .expect("GetGUIThreadInfo should expose the native caret");
        assert_eq!(rect.right - rect.left, 2);
        assert_eq!(rect.bottom - rect.top, 24);
    }

    #[test]
    fn library_mode_uses_a_roomier_window_than_the_quick_panel() {
        assert_eq!(
            window_size_dip(WindowMode::Quick),
            ScreenSize::new(800, 580)
        );
        assert_eq!(
            window_size_dip(WindowMode::Library),
            ScreenSize::new(1080, 720)
        );
    }

    #[test]
    fn window_minimum_is_disabled_for_quick_mode_and_restored_for_library_mode() {
        let work_area = ScreenRect::new(20, 20, 1900, 1020);

        assert_eq!(
            window_min_size_native(WindowMode::Quick, work_area, 1.25),
            None
        );
        assert_eq!(
            window_min_size_native(WindowMode::Library, work_area, 1.25),
            Some(ScreenSize::new(800, 550))
        );

        let small_work_area = ScreenRect::new(0, 0, 1_000, 600);
        assert_eq!(
            window_min_size_native(WindowMode::Library, small_work_area, 1.5),
            Some(ScreenSize::new(960, 600))
        );
    }

    #[test]
    fn native_window_failures_keep_the_operation_context() {
        assert_eq!(
            window_operation_result("退出最大化状态", Err::<(), _>("access denied")),
            Err("退出最大化状态: access denied".to_owned())
        );
    }

    #[test]
    fn startup_config_does_not_reintroduce_a_static_quick_panel_minimum() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("tauri.conf.json should be valid JSON");
        let window = &config["app"]["windows"][0];

        assert!(window.get("minWidth").is_none());
        assert!(window.get("minHeight").is_none());
    }

    #[test]
    fn elevated_targets_use_the_helper_only_when_the_user_allows_it() {
        assert_eq!(
            choose_paste_strategy(false, true, true),
            PasteStrategy::ElevatedHelper
        );
        assert_eq!(
            choose_paste_strategy(false, true, false),
            PasteStrategy::CopyOnly
        );
        assert_eq!(
            choose_paste_strategy(true, true, true),
            PasteStrategy::CopyOnly
        );
        assert_eq!(
            choose_paste_strategy(false, false, true),
            PasteStrategy::Direct
        );
    }

    #[test]
    fn paste_strategy_maps_to_one_closed_terminal_metric() {
        assert_eq!(
            paste_strategy_terminal_outcome(PasteStrategy::Direct, true),
            metrics::PasteTerminalOutcome::DirectSucceeded,
        );
        assert_eq!(
            paste_strategy_terminal_outcome(PasteStrategy::Direct, false),
            metrics::PasteTerminalOutcome::DirectFailed,
        );
        assert_eq!(
            paste_strategy_terminal_outcome(PasteStrategy::ElevatedHelper, true),
            metrics::PasteTerminalOutcome::ElevatedSucceeded,
        );
        assert_eq!(
            paste_strategy_terminal_outcome(PasteStrategy::ElevatedHelper, false),
            metrics::PasteTerminalOutcome::ElevatedFailed,
        );
        assert_eq!(
            paste_strategy_terminal_outcome(PasteStrategy::CopyOnly, false),
            metrics::PasteTerminalOutcome::ElevationDisabled,
        );
    }

    #[test]
    fn capture_decision_maps_every_stable_sequence_to_one_terminal_metric() {
        assert_eq!(
            captured_snapshot_terminal_outcome(true, true, false, false, true, Some(true)),
            metrics::CaptureTerminalOutcome::InternalWrite,
        );
        assert_eq!(
            captured_snapshot_terminal_outcome(false, false, false, false, true, Some(true)),
            metrics::CaptureTerminalOutcome::Duplicate,
        );
        assert_eq!(
            captured_snapshot_terminal_outcome(false, true, true, false, true, Some(true)),
            metrics::CaptureTerminalOutcome::Paused,
        );
        assert_eq!(
            captured_snapshot_terminal_outcome(false, true, false, true, true, Some(true)),
            metrics::CaptureTerminalOutcome::Excluded,
        );
        assert_eq!(
            captured_snapshot_terminal_outcome(false, true, false, false, false, None),
            metrics::CaptureTerminalOutcome::ExternalFailed,
        );
        assert_eq!(
            captured_snapshot_terminal_outcome(false, true, false, false, true, Some(true)),
            metrics::CaptureTerminalOutcome::ExternalDelivered,
        );
        assert_eq!(
            captured_snapshot_terminal_outcome(false, true, false, false, true, Some(false)),
            metrics::CaptureTerminalOutcome::ExternalFailed,
        );
    }

    #[test]
    fn missing_clipboard_format_is_a_mismatch_and_a_busy_reader_is_inconclusive() {
        assert_eq!(
            clipboard_read_matches(
                Err::<String, _>(ClipboardError::ContentNotAvailable),
                |_| true
            ),
            Some(false)
        );
        assert_eq!(
            clipboard_read_matches(Err::<String, _>(ClipboardError::ClipboardOccupied), |_| {
                true
            }),
            None
        );
    }

    #[test]
    fn clipboard_write_retries_contention_but_stops_on_a_permanent_error() {
        let mut attempts = 0;
        let written = retry_clipboard_write(
            || {
                attempts += 1;
                if attempts < 3 {
                    Err("busy")
                } else {
                    Ok(Some(42))
                }
            },
            |reason| *reason == "busy",
        );
        assert_eq!(written, Ok(Some(42)));
        assert_eq!(attempts, 3);

        let mut attempts = 0;
        let rejected = retry_clipboard_write(
            || {
                attempts += 1;
                Err::<(), _>("invalid")
            },
            |reason| *reason == "busy",
        );
        assert_eq!(rejected, Err("invalid"));
        assert_eq!(attempts, 1);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn helper_arguments_only_select_an_authenticated_pipe_session() {
        assert_eq!(parse_elevated_helper_arguments(&["--hidden".into()]), None);
        assert_eq!(
            parse_elevated_helper_arguments(&["--mypaste-elevated-paste".into()]),
            Some(Err(()))
        );
        let valid = parse_elevated_helper_arguments(&[
            "--mypaste-elevated-paste".into(),
            "41".into(),
            "123456".into(),
            "00112233445566778899aabbccddeeff".into(),
        ]);
        assert_eq!(
            valid,
            Some(Ok(ElevatedHelperInvocation {
                parent_process_id: 41,
                deadline_ms: 123456,
                nonce: "00112233445566778899aabbccddeeff".into(),
            }))
        );

        // 旧协议允许调用方直接指定目标窗口并伪造本地 proof；该形式必须永久拒绝。
        assert_eq!(
            parse_elevated_helper_arguments(&[
                "--mypaste-elevated-paste".into(),
                "4242".into(),
                "77".into(),
                "123456".into(),
                "00112233445566778899aabbccddeeff".into(),
            ]),
            Some(Err(()))
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn ctrl_v_input_sequence_releases_keys_in_reverse_order() {
        use windows::Win32::UI::Input::KeyboardAndMouse::{KEYEVENTF_KEYUP, VK_CONTROL, VK_V};

        let inputs = ctrl_v_inputs();
        assert_eq!(inputs.len(), 4);
        unsafe {
            assert_eq!(inputs[0].Anonymous.ki.wVk, VK_CONTROL);
            assert_eq!(inputs[1].Anonymous.ki.wVk, VK_V);
            assert!(inputs[2].Anonymous.ki.dwFlags.contains(KEYEVENTF_KEYUP));
            assert!(inputs[3].Anonymous.ki.dwFlags.contains(KEYEVENTF_KEYUP));
        }
    }

    #[test]
    fn clipboard_initialization_retries_are_finite() {
        let mut attempts = 0;
        let result = retry_with_delay(4, Duration::ZERO, || {
            attempts += 1;
            (attempts == 4).then_some("ready")
        });

        assert_eq!(result, Some("ready"));
        assert_eq!(attempts, 4);
        let never = retry_with_delay(4, Duration::ZERO, || None::<()>);
        assert!(never.is_none());
    }

    #[test]
    fn clipboard_snapshot_read_retries_transient_contention_before_succeeding() {
        let mut attempts = 0;
        let outcome = retry_clipboard_snapshot_read(4, Duration::ZERO, || {
            attempts += 1;
            if attempts < 3 {
                ClipboardReadAttempt::Retryable
            } else {
                ClipboardReadAttempt::Captured {
                    snapshot: ClipboardSnapshot::Text("重试成功".into()),
                    sequence: Some(41),
                }
            }
        });

        assert_eq!(attempts, 3);
        assert!(matches!(
            outcome,
            ClipboardReadOutcome::Captured {
                snapshot: ClipboardSnapshot::Text(ref text),
                sequence: Some(41),
            } if text == "重试成功"
        ));
    }

    #[test]
    fn retry_outcome_carries_the_sequence_from_the_stable_successful_attempt() {
        let snapshot = ClipboardSnapshot::Text("重试后的新内容".into());
        let signature = snapshot_signature(&snapshot);
        let writes = InternalClipboardWrites::default();
        let pending = writes.begin(&snapshot);
        writes.commit(pending, Some(42));
        let mut attempts = 0;

        let outcome = retry_clipboard_snapshot_read(2, Duration::ZERO, || {
            attempts += 1;
            if attempts == 1 {
                ClipboardReadAttempt::Retryable
            } else {
                ClipboardReadAttempt::Captured {
                    snapshot: ClipboardSnapshot::Text("重试后的新内容".into()),
                    sequence: Some(42),
                }
            }
        });

        assert!(matches!(
            outcome,
            ClipboardReadOutcome::Captured {
                sequence: Some(42),
                ..
            }
        ));
        assert_eq!(committed_clipboard_sequence(Some(41), &outcome), Some(42));
        let actual_sequence = match outcome {
            ClipboardReadOutcome::Captured { sequence, .. } => sequence,
            _ => unreachable!("stable capture expected"),
        };
        assert!(writes.consume(actual_sequence, signature));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_image_fallback_carries_omissions_through_retry_to_monitor_payload() {
        let omitted_package = clipboard_formats::FormatPackage {
            omitted_formats: vec![
                clipboard_formats::ClipboardFormatKind::Html,
                clipboard_formats::ClipboardFormatKind::Rtf,
            ],
            ..clipboard_formats::FormatPackage::default()
        };
        let attempt = complete_windows_image_fallback(
            omitted_package,
            Some(73),
            ClipboardReadAttempt::Captured {
                snapshot: ClipboardSnapshot::Image {
                    width: 1,
                    height: 1,
                    bytes: vec![1, 2, 3, 255],
                    png_bytes: None,
                    omitted_formats: Vec::new(),
                },
                sequence: None,
            },
            Some(73),
        );
        let mut attempt = Some(attempt);
        let outcome = retry_clipboard_snapshot_read(1, Duration::ZERO, || {
            attempt.take().expect("one monitor read attempt")
        });

        let ClipboardReadOutcome::Captured {
            snapshot,
            sequence: Some(73),
        } = outcome
        else {
            panic!("stable image fallback should reach the monitor as a captured outcome");
        };
        let payload = snapshot_payload(snapshot, None).expect("monitor event candidate");
        assert_eq!(
            payload.omitted_formats,
            vec![
                clipboard_formats::ClipboardFormatKind::Html,
                clipboard_formats::ClipboardFormatKind::Rtf,
            ]
        );
        let json = serde_json::to_value(payload).expect("serialize monitor payload");
        assert_eq!(json["omittedFormats"], serde_json::json!(["html", "rtf"]));
        let history_formats: Vec<history::ClipboardFormat> =
            serde_json::from_value(json["omittedFormats"].clone())
                .expect("monitor omissions match the history JSON contract");
        assert_eq!(
            history_formats,
            vec![
                history::ClipboardFormat::Html,
                history::ClipboardFormat::Rtf,
            ]
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_ignored_package_reaches_the_monitor_outcome_without_an_image() {
        let omitted_package = clipboard_formats::FormatPackage {
            omitted_formats: vec![clipboard_formats::ClipboardFormatKind::Html],
            ..clipboard_formats::FormatPackage::default()
        };
        let attempt = complete_windows_image_fallback(
            omitted_package,
            Some(74),
            ClipboardReadAttempt::Ignored {
                package: clipboard_formats::FormatPackage::default(),
                sequence: None,
            },
            Some(74),
        );
        let mut attempt = Some(attempt);
        let outcome = retry_clipboard_snapshot_read(1, Duration::ZERO, || {
            attempt.take().expect("one monitor read attempt")
        });

        let candidate = monitor_omission_candidate(&outcome)
            .expect("the monitor should retain an omission-only package candidate");
        assert_eq!(candidate.sequence, Some(74));
        assert_eq!(
            candidate.package.omitted_formats,
            vec![clipboard_formats::ClipboardFormatKind::Html]
        );
        assert!(matches!(
            outcome,
            ClipboardReadOutcome::Ignored {
                package: clipboard_formats::FormatPackage { ref omitted_formats, .. },
                sequence: Some(74),
            } if omitted_formats == &[clipboard_formats::ClipboardFormatKind::Html]
        ));
    }

    #[test]
    fn clipboard_snapshot_read_stops_after_a_finite_retry_budget() {
        let mut attempts = 0;
        let outcome = retry_clipboard_snapshot_read(4, Duration::ZERO, || {
            attempts += 1;
            ClipboardReadAttempt::<ClipboardSnapshot>::Retryable
        });

        assert_eq!(attempts, 4);
        assert!(matches!(outcome, ClipboardReadOutcome::Exhausted));
    }

    #[test]
    fn clipboard_sequence_is_committed_only_after_a_terminal_read_outcome() {
        let previous = Some(40);

        assert_eq!(
            committed_clipboard_sequence(
                previous,
                &ClipboardReadOutcome::<ClipboardSnapshot>::Exhausted,
            ),
            previous
        );
        assert_eq!(
            committed_clipboard_sequence(
                previous,
                &ClipboardReadOutcome::Captured {
                    snapshot: ClipboardSnapshot::Text("内容".into()),
                    sequence: Some(41),
                },
            ),
            Some(41)
        );
        assert_eq!(
            committed_clipboard_sequence(
                previous,
                &ClipboardReadOutcome::<ClipboardSnapshot>::Ignored {
                    package: clipboard_formats::FormatPackage::default(),
                    sequence: Some(41),
                },
            ),
            Some(41)
        );
    }

    #[test]
    fn clipboard_open_backoff_grows_and_caps_without_retiring_the_sequence() {
        let mut now = Instant::now();
        let mut previous = None;
        for delay in [800, 2_000, 5_000, 5_000] {
            let state =
                ClipboardReadBackoff::after_failure(previous, Some(41), "clipboard-open", now)
                    .expect("clipboard contention can clear without changing the sequence");
            assert!(state.is_waiting(Some(41), now));
            assert!(state.is_waiting(None, now));
            assert!(!state.is_waiting(Some(42), now));
            now += Duration::from_millis(delay);
            assert_eq!(state.retry_at, now);
            assert!(!state.is_waiting(Some(41), now));
            previous = Some(state);
        }
    }

    #[test]
    fn repeated_required_format_failures_retire_only_a_known_unchanged_sequence() {
        let now = Instant::now();
        let fail = |previous, sequence| {
            ClipboardReadBackoff::after_failure(previous, sequence, "required-format-read", now)
        };
        let first = fail(None, Some(41)).unwrap();
        let second = fail(Some(first), Some(41)).unwrap();
        assert_eq!(second.retry_at, now + Duration::from_secs(2));
        assert!(fail(Some(second), Some(41)).is_none());

        let first = fail(None, Some(41)).unwrap();
        let newer = fail(Some(first), Some(42)).unwrap();
        assert_eq!(newer.retry_at, now + Duration::from_millis(800));
        assert_eq!(newer.required_format_failures, 1);
        let mut unknown = None;
        for _ in 0..5 {
            unknown = fail(unknown, None);
            assert!(unknown.is_some());
        }
    }

    #[test]
    fn tray_library_sections_match_the_frontend_event_contract() {
        assert_eq!(LIBRARY_OPEN_REQUESTED_EVENT, "library://open-requested");
        assert_eq!(
            serde_json::to_value(TrayLibrarySection::All).unwrap(),
            "all"
        );
        assert_eq!(
            serde_json::to_value(TrayLibrarySection::Settings).unwrap(),
            "settings"
        );
        let source = include_str!("lib.rs");
        let open = source
            .split_once("fn open_library_from_tray(")
            .unwrap()
            .1
            .split_once("fn current_quick_panel_session_id(")
            .unwrap()
            .0;
        assert!(
            open.find("enter_library_mode(app)").unwrap()
                < open.find("present_main_window(app)").unwrap()
        );
        let menu = source
            .split_once(".on_menu_event(")
            .unwrap()
            .1
            .split_once(".on_tray_icon_event(")
            .unwrap()
            .0;
        assert_eq!(menu.matches("open_library_from_tray(").count(), 3);
        assert!(!menu.contains("show_quick_panel("));
        assert!(menu.contains("UPDATE_CHECK_REQUESTED_EVENT"));
    }

    #[test]
    fn capture_signature_is_committed_only_after_an_event_is_delivered() {
        let previous = Some(7);

        assert_eq!(
            committed_capture_signature(previous, 8, false, true),
            previous
        );
        assert_eq!(
            committed_capture_signature(previous, 8, true, false),
            previous
        );
        assert_eq!(
            committed_capture_signature(previous, 8, true, true),
            Some(8)
        );
    }

    #[test]
    fn capture_health_distinguishes_starting_available_and_unavailable() {
        let health = CaptureHealth::default();
        assert_eq!(
            health.snapshot(),
            CaptureAvailabilityPayload {
                available: false,
                initialized: false
            }
        );
        health.finish(true);
        assert_eq!(
            health.snapshot(),
            CaptureAvailabilityPayload {
                available: true,
                initialized: true
            }
        );
        health.finish(false);
        assert_eq!(
            health.snapshot(),
            CaptureAvailabilityPayload {
                available: false,
                initialized: true
            }
        );
    }

    #[test]
    fn tray_capture_text_matches_restored_pause_state() {
        assert_eq!(capture_menu_text(true), "恢复记录");
        assert_eq!(capture_menu_text(false), "暂停记录");
    }

    #[test]
    fn startup_allows_screen_capture_before_user_settings_load() {
        assert!(!initial_screen_capture_protection());
    }

    #[test]
    fn bounded_worker_wait_returns_on_timeout() {
        let started = Instant::now();
        let result = run_with_timeout(Duration::from_millis(10), || {
            thread::sleep(Duration::from_millis(80));
            true
        });

        assert_eq!(result, None);
        assert!(started.elapsed() < Duration::from_millis(70));
    }

    #[test]
    fn pending_quit_is_consumed_by_the_fallback_once() {
        let requested = AtomicU64::new(0);
        assert!(mark_quit_requested(&requested, 1));
        assert!(!mark_quit_requested(&requested, 2));
        assert!(take_pending_quit(&requested, 1));
        assert!(!take_pending_quit(&requested, 1));
    }

    #[test]
    fn cancelled_quit_skips_fallback_and_can_be_requested_again() {
        let requested = AtomicU64::new(0);
        assert!(mark_quit_requested(&requested, 1));

        cancel_quit_request(&requested);

        assert!(!take_pending_quit(&requested, 1));
        assert!(mark_quit_requested(&requested, 2));
        assert!(!take_pending_quit(&requested, 1));
        assert!(take_pending_quit(&requested, 2));
    }

    #[test]
    fn modifier_recheck_waits_for_release_respects_timeout_and_elevated_deadline() {
        let mut polls = 0usize;
        assert!(wait_for_modifiers_released_with(
            Duration::from_millis(200),
            Some(10_000),
            || {
                polls += 1;
                polls >= 3
            },
            || Some(1_000),
            Duration::from_millis(1),
        ));
        assert_eq!(polls, 3);

        let mut timeout_polls = 0usize;
        assert!(!wait_for_modifiers_released_with(
            Duration::from_millis(15),
            None,
            || {
                timeout_polls += 1;
                false
            },
            || Some(1_000),
            Duration::from_millis(3),
        ));
        assert!(timeout_polls >= 1);

        let mut deadline_polls = 0usize;
        assert!(!wait_for_modifiers_released_with(
            Duration::from_millis(200),
            Some(1_000),
            || {
                deadline_polls += 1;
                true
            },
            || Some(1_000),
            Duration::from_millis(1),
        ));
        assert_eq!(deadline_polls, 0);
    }

    #[test]
    fn paste_write_and_settings_commands_offload_and_release_clipboard_lock_before_paste() {
        let source = include_str!("lib.rs");
        for command in [
            "write_clipboard_text",
            "write_clipboard_image",
            "write_clipboard_formats",
            "write_clipboard_files",
            "save_user_settings",
            "paste_clipboard_text",
            "paste_clipboard_formats",
            "paste_clipboard_files",
            "paste_clipboard_image",
        ] {
            let signature = format!("async fn {command}(");
            let (_, body_after) = source
                .split_once(&signature)
                .unwrap_or_else(|| panic!("expected async command {command}"));
            let body = body_after
                .split_once("\n#[tauri::command]")
                .or_else(|| body_after.split_once("\n#[cfg_attr(mobile"))
                .map_or(body_after, |(section, _)| section);
            assert!(
                body.contains("spawn_blocking("),
                "{command} must offload blocking work to spawn_blocking"
            );
            if command.starts_with("paste_clipboard_") {
                let drop_offset = body.find("drop(access);").unwrap_or_else(|| {
                    panic!("{command} must release CLIPBOARD_ACCESS explicitly")
                });
                let paste_offset = body
                    .find("paste_to_remembered_target(")
                    .unwrap_or_else(|| panic!("{command} must invoke paste_to_remembered_target"));
                assert!(
                    drop_offset < paste_offset,
                    "{command} must drop CLIPBOARD_ACCESS before paste_to_remembered_target"
                );
            }
        }

        let paste_target_fn = source
            .split_once("fn paste_to_remembered_target(")
            .expect("paste_to_remembered_target source")
            .1
            .split_once("fn paste_command_error(")
            .expect("paste_to_remembered_target end")
            .0;
        let allow_offset = paste_target_fn
            .find("allow_target_foreground(identity.process_id)")
            .expect("allow_target_foreground call");
        let hide_offset = paste_target_fn
            .find("window.hide()")
            .expect("window.hide call");
        assert!(allow_offset < hide_offset);
    }

    #[test]
    fn clipboard_read_retry_uses_short_backoff_and_stops_on_first_non_retryable_result() {
        assert_eq!(
            CLIPBOARD_READ_RETRY_DELAYS,
            [
                Duration::from_millis(15),
                Duration::from_millis(30),
                Duration::from_millis(60),
                Duration::from_millis(100),
            ]
        );

        let zero_delays = [Duration::ZERO; 4];
        let mut attempts = 0usize;
        let exhausted: ClipboardReadOutcome<u32> =
            retry_clipboard_snapshot_read_with_delays(&zero_delays, |last_attempt| {
                assert_eq!(last_attempt, attempts == zero_delays.len());
                attempts += 1;
                ClipboardReadAttempt::Retryable
            });
        assert!(matches!(exhausted, ClipboardReadOutcome::Exhausted));
        assert_eq!(attempts, zero_delays.len() + 1);

        let mut early_attempts = 0usize;
        let captured = retry_clipboard_snapshot_read_with_delays(&zero_delays, |_| {
            early_attempts += 1;
            if early_attempts == 2 {
                ClipboardReadAttempt::Captured {
                    snapshot: 42_u32,
                    sequence: Some(7),
                }
            } else {
                ClipboardReadAttempt::Retryable
            }
        });
        assert!(matches!(
            captured,
            ClipboardReadOutcome::Captured {
                snapshot: 42,
                sequence: Some(7)
            }
        ));
        assert_eq!(early_attempts, 2);
    }

    #[test]
    fn clipboard_exhaustion_distinguishes_outcomes_and_never_throttles_drops() {
        let mut throttle = diagnostics::WarningThrottle::default();
        let now = Instant::now();

        let superseded =
            resolve_clipboard_exhaustion(None, Some(10), Some(11), "open-clipboard", now);
        assert_eq!(superseded.outcome, ClipboardExhaustionOutcome::Superseded);
        assert!(superseded.next_backoff.is_none());
        assert!(superseded.retired_sequence.is_none());
        assert!(!superseded.record_retry_exhausted);
        assert!(superseded.outcome.should_log(&mut throttle, now));

        let mut backoff = None;
        for failures in 1..REQUIRED_FORMAT_FAILURE_LIMIT {
            let scheduled = resolve_clipboard_exhaustion(
                backoff,
                Some(11),
                Some(11),
                "required-format-read",
                now,
            );
            assert_eq!(
                scheduled.outcome,
                ClipboardExhaustionOutcome::RetryScheduled
            );
            let next = scheduled.next_backoff.as_ref().unwrap();
            assert_eq!(
                next.file_fallback_sequence(Some(11)),
                (failures + 1 == REQUIRED_FORMAT_FAILURE_LIMIT).then_some(11)
            );
            assert_eq!(next.file_fallback_sequence(Some(12)), None);
            assert_eq!(next.file_fallback_sequence(None), None);
            assert!(scheduled.retired_sequence.is_none());
            assert!(!scheduled.record_retry_exhausted);
            assert!(!scheduled.outcome.should_log(&mut throttle, now));
            backoff = scheduled.next_backoff;
        }

        let dropped =
            resolve_clipboard_exhaustion(backoff, Some(11), Some(11), "required-format-read", now);
        assert_eq!(dropped.outcome, ClipboardExhaustionOutcome::Dropped);
        assert!(dropped.next_backoff.is_none());
        assert_eq!(dropped.retired_sequence, Some(11));
        assert!(dropped.record_retry_exhausted);
        assert!(
            dropped.outcome.should_log(&mut throttle, now),
            "dropped outcome must bypass warning throttle"
        );
    }

    #[test]
    fn native_png_capture_preserves_original_png_bytes_and_computes_v1_rgba_hash() {
        let rgba = vec![77, 111, 206, 255];
        let mut raw_png = Vec::new();
        image::DynamicImage::ImageRgba8(RgbaImage::from_raw(1, 1, rgba.clone()).expect("1x1 rgba"))
            .write_to(&mut Cursor::new(&mut raw_png), ImageFormat::Png)
            .expect("encode fixture png");
        let expected_data_url = format!("data:image/png;base64,{}", STANDARD.encode(&raw_png));

        let payload = snapshot_payload(
            ClipboardSnapshot::Image {
                width: 1,
                height: 1,
                bytes: rgba.clone(),
                png_bytes: Some(raw_png),
                omitted_formats: Vec::new(),
            },
            None,
        )
        .expect("payload from native png");

        assert_eq!(payload.content, expected_data_url);
        assert_eq!(
            payload.image_hash,
            image_capture_hash(1, 1, &rgba),
            "native PNG capture must preserve v1 RGBA hash compatibility"
        );
    }

    #[test]
    fn cross_monitor_or_dpi_switch_prepositions_before_resizing() {
        let primary = (ScreenPoint::new(0, 0), 1.0);
        let secondary_same_dpi = (ScreenPoint::new(1920, 0), 1.0);
        let same_origin_hidpi = (ScreenPoint::new(0, 0), 1.5);

        assert!(!should_preposition_before_resize(None, primary));
        assert!(!should_preposition_before_resize(Some(primary), primary));
        assert!(should_preposition_before_resize(
            Some(primary),
            secondary_same_dpi
        ));
        assert!(should_preposition_before_resize(
            Some(primary),
            same_origin_hidpi
        ));
    }

    #[test]
    fn executable_icon_cache_key_normalizes_without_touching_disk() {
        assert_eq!(
            executable_icon_cache_key(Path::new(r"\\?\C:\Program Files//App\\Tool.EXE")),
            r"c:\program files\app\tool.exe"
        );
        assert_eq!(
            executable_icon_cache_key(Path::new(r"\\?\UNC\Server\Share\Bin\App.exe\")),
            r"\\server\share\bin\app.exe"
        );
        assert_eq!(
            executable_icon_cache_key(Path::new(r"C:/NonExistent/Path/App.exe")),
            r"c:\nonexistent\path\app.exe"
        );
    }

    #[test]
    fn event_driven_clipboard_monitor_timer_clamping_and_power_resume_triggers() {
        assert_eq!(clipboard_monitor_next_timer_ms(None), None);
        assert_eq!(
            clipboard_monitor_next_timer_ms(Some(Duration::ZERO)),
            Some(10)
        );
        assert_eq!(
            clipboard_monitor_next_timer_ms(Some(Duration::from_millis(800))),
            Some(800)
        );
        assert_eq!(
            clipboard_monitor_next_timer_ms(Some(Duration::from_secs(120))),
            Some(60_000)
        );

        assert!(power_broadcast_triggers_clipboard_recheck(
            PBT_APMRESUMESUSPEND_EVENT
        ));
        assert!(power_broadcast_triggers_clipboard_recheck(
            PBT_APMRESUMEAUTOMATIC_EVENT
        ));
        assert!(!power_broadcast_triggers_clipboard_recheck(0x0004));

        let now = Instant::now();
        let backoff = ClipboardReadBackoff::after_failure(None, Some(9), "open-clipboard", now)
            .expect("backoff scheduled");
        assert!(backoff.remaining_delay(now) >= Duration::from_millis(10));
        assert!(backoff.remaining_delay(now) <= CLIPBOARD_READ_BACKOFF[0]);
    }

    #[test]
    fn tray_left_click_is_suppressed_immediately_after_quick_panel_auto_hide() {
        let now = Instant::now();
        assert!(!tray_click_suppressed_by_recent_auto_hide(None, now));
        assert!(tray_click_suppressed_by_recent_auto_hide(
            Some(now),
            now + Duration::from_millis(50)
        ));
        assert!(!tray_click_suppressed_by_recent_auto_hide(
            Some(now),
            now + TRAY_CLICK_AFTER_AUTO_HIDE_DEBOUNCE
        ));

        let state = LastQuickPanelAutoHide::default();
        state.record(now);
        assert!(state.take_if_recent(now + Duration::from_millis(80)));
        // 抑制一次后立即清除，避免吞掉用户紧接着的主动点击。
        assert!(!state.take_if_recent(now + Duration::from_millis(100)));
    }

    #[test]
    fn paste_clipboard_files_and_history_dialogs_follow_round2_safety_contracts() {
        let source = include_str!("lib.rs");

        let paste_files = source
            .split_once("async fn paste_clipboard_files(")
            .expect("paste_clipboard_files source")
            .1
            .split_once("async fn paste_clipboard_image(")
            .expect("paste_clipboard_files end")
            .0;
        let source_check = paste_files
            .find("check_file_copy_sources(&paths)")
            .expect("paste_clipboard_files must validate source files");
        let write_access = paste_files
            .find("clipboard_write_access()")
            .expect("paste_clipboard_files must acquire write access");
        assert!(source_check < write_access);

        for command in ["create_history_backup", "prepare_history_restore"] {
            let body = source
                .split_once(&format!("async fn {command}("))
                .expect("history dialog command")
                .1
                .split_once("\n}\n")
                .expect("history dialog command end")
                .0;
            // 验证先释放连接检查锁，再无跨线程 owner 弹文件框，最后再加锁执行备份/恢复。
            assert_eq!(body.matches("run_history_operation(").count(), 2);
            assert!(!body.contains("_with_owner"));
            assert!(!body.contains("owner_hwnd"));
        }

        let shutdown = source
            .split_once("fn prepare_app_shutdown(")
            .expect("prepare_app_shutdown source")
            .1
            .split_once("fn flush_acceptance_metrics(")
            .expect("prepare_app_shutdown end")
            .0;
        assert!(shutdown.contains("stop_foreground_tracking(app);"));
        assert!(shutdown.contains("stop_clipboard_monitor();"));

        let activate = source
            .split_once("fn activate_quick_panel_from_foreground(")
            .expect("activate_quick_panel_from_foreground source")
            .1
            .split_once("fn show_quick_panel(")
            .expect("activate_quick_panel_from_foreground end")
            .0;
        assert!(activate.contains("nudge_clipboard_monitor();"));
        assert!(activate.contains("capture_foreground_paste_target_cached("));
    }

    #[test]
    fn monitor_reentrant_trigger_queues_recheck_without_mutable_aliasing() {
        let state = MonitorWindowState::new(0usize);
        let reentered = std::cell::Cell::new(false);
        drive_monitor_reentrant_trigger(&state, |count| {
            *count += 1;
            if *count == 1 {
                // 模拟在 process_pending 期间同步收到另一条剪贴板消息重入 wndproc。
                drive_monitor_reentrant_trigger(&state, |_| {
                    panic!("重入调用不应在外层借用期间直接进入回调");
                });
                reentered.set(true);
            }
            true
        });
        assert!(reentered.get());
        assert_eq!(*state.processor.borrow(), 2);
        assert!(!state.recheck_pending.get());

        // 若回调返回 false（模拟窗口在回调期间销毁），即便存在挂起重查也必须立刻停止。
        let destroyed_state = MonitorWindowState::new(0usize);
        drive_monitor_reentrant_trigger(&destroyed_state, |count| {
            *count += 1;
            drive_monitor_reentrant_trigger(&destroyed_state, |_| {
                panic!("重入调用不应在销毁路径直接进入回调");
            });
            false
        });
        assert_eq!(*destroyed_state.processor.borrow(), 1);
        assert!(!destroyed_state.recheck_pending.get());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn native_png_decode_failure_returns_ignored_without_arboard_fallback() {
        let invalid = complete_windows_native_png_read(
            clipboard_formats::FormatPackage::default(),
            Some(42),
            clipboard_formats::WindowsClipboardPngRead::Captured {
                png: b"not-a-valid-png".to_vec(),
                sequence: Some(42),
            },
            || Some(42),
        );
        match invalid {
            NativePngFallbackOutcome::Done(ClipboardReadAttempt::Ignored { package, sequence }) => {
                assert_eq!(sequence, Some(42));
                assert_eq!(
                    package.omitted_formats,
                    vec![clipboard_formats::ClipboardFormatKind::Image]
                );
            }
            _ => panic!("损坏的原生 PNG 必须直接忽略，不得回退到无限制 arboard"),
        }

        let oversized = complete_windows_native_png_read(
            clipboard_formats::FormatPackage::default(),
            Some(43),
            clipboard_formats::WindowsClipboardPngRead::Captured {
                png: vec![0_u8; clipboard_formats::MAX_CLIPBOARD_IMAGE_SOURCE_BYTES + 1],
                sequence: Some(43),
            },
            || Some(43),
        );
        assert!(matches!(
            oversized,
            NativePngFallbackOutcome::Done(ClipboardReadAttempt::Ignored {
                sequence: Some(43),
                ..
            })
        ));

        let absent = complete_windows_native_png_read(
            clipboard_formats::FormatPackage::default(),
            Some(44),
            clipboard_formats::WindowsClipboardPngRead::Absent,
            || Some(44),
        );
        assert!(matches!(
            absent,
            NativePngFallbackOutcome::FallbackToArboard(_)
        ));

        let mut valid_png = Vec::new();
        PngEncoder::new_with_quality(&mut valid_png, PngCompressionType::Fast, PngFilterType::Sub)
            .write_image(&[10, 20, 30, 255], 1, 1, image::ExtendedColorType::Rgba8)
            .expect("encode 1x1 png");
        let captured = complete_windows_native_png_read(
            clipboard_formats::FormatPackage::default(),
            Some(45),
            clipboard_formats::WindowsClipboardPngRead::Captured {
                png: valid_png.clone(),
                sequence: Some(45),
            },
            || Some(45),
        );
        match captured {
            NativePngFallbackOutcome::Done(ClipboardReadAttempt::Captured {
                snapshot:
                    ClipboardSnapshot::Image {
                        width: 1,
                        height: 1,
                        png_bytes: Some(png),
                        ..
                    },
                sequence: Some(45),
            }) => assert_eq!(png, valid_png),
            _ => panic!("合法原生 PNG 应直接捕获并保留原始字节"),
        }
    }

    #[test]
    fn cross_dpi_window_geometry_steps_presize_on_target_monitor_before_authoritative_pass() {
        assert_eq!(
            window_geometry_steps(true),
            &[
                WindowGeometryStep::PreClearMinSize,
                WindowGeometryStep::PrePosition,
                WindowGeometryStep::PreSize,
                WindowGeometryStep::SetMinSize,
                WindowGeometryStep::SetSize,
                WindowGeometryStep::SetPosition,
            ]
        );
        assert_eq!(
            window_geometry_steps(false),
            &[
                WindowGeometryStep::SetMinSize,
                WindowGeometryStep::SetSize,
                WindowGeometryStep::SetPosition,
            ]
        );
    }

    #[test]
    fn audit_round_hardening_contracts_for_monitor_dialogs_hooks_and_paste_locks() {
        let lib_source = include_str!("lib.rs");
        let actions_source = include_str!("system_actions.rs");

        // 1 & 2. 事件驱动监听窗口必须为隐藏顶层工具窗口，禁止 HWND_MESSAGE，且完整清理 GWLP_USERDATA 与异常退出。
        let monitor_fn = lib_source
            .split_once("fn run_windows_event_driven_clipboard_monitor(")
            .expect("monitor function")
            .1
            .split_once("fn start_clipboard_monitor(")
            .expect("monitor function end")
            .0;
        assert!(monitor_fn.contains("WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE"));
        assert!(!monitor_fn.contains("Some(HWND_MESSAGE)"));
        assert!(!monitor_fn.contains("HWND_MESSAGE,"));
        assert!(monitor_fn.contains("drive_monitor_reentrant_trigger("));
        assert!(monitor_fn.contains("IsWindow(Some(hwnd)).as_bool()"));
        assert!(
            monitor_fn
                .matches("SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);")
                .count()
                >= 2
        );

        // 3. 文件对话框在独立 STA 线程全部使用 dialog.Show(None)，不存在跨线程 owner_hwnd。
        assert!(actions_source.matches("dialog.Show(None)").count() >= 3);
        assert!(!actions_source.contains("owner_hwnd"));

        // 6. UnhookWinEvent 必须绑定安装线程并在主线程退出事件兜底。
        let hook_section = lib_source
            .split_once("static FOREGROUND_EVENT_HOOK_THREAD_ID")
            .expect("hook thread id")
            .1
            .split_once("fn recent_external_target(")
            .expect("hook section end")
            .0;
        assert!(hook_section.contains("GetCurrentThreadId()"));
        assert!(hook_section.contains("run_on_main_thread("));
        let exit_section = lib_source
            .split_once("if let tauri::RunEvent::Exit = event")
            .expect("RunEvent::Exit")
            .1;
        assert!(exit_section.contains("unhook_foreground_tracking_on_owner_thread()"));

        // 9. 纯文本写入走内部自写标记；提权复核加锁；4 条粘贴命令先取 PASTE_OPERATION 再取 CLIPBOARD_ACCESS。
        let write_text_fn = lib_source
            .split_once("fn write_text_to_clipboard(")
            .expect("write_text_to_clipboard")
            .1
            .split_once("async fn write_clipboard_image(")
            .expect("write_text_to_clipboard end")
            .0;
        assert!(write_text_fn.contains("clipboard_formats::write_plain_text_internal(text)"));

        let verify_elevated = lib_source
            .split_once("fn verified_elevated_clipboard_sequence(")
            .expect("verified_elevated_clipboard_sequence")
            .1
            .split_once("fn retry_clipboard_write")
            .expect("verified_elevated_clipboard_sequence end")
            .0;
        assert!(verify_elevated.contains("clipboard_write_access()"));

        for paste_cmd in [
            "async fn paste_clipboard_text(",
            "async fn paste_clipboard_formats(",
            "async fn paste_clipboard_files(",
            "async fn paste_clipboard_image(",
        ] {
            let body = lib_source
                .split_once(paste_cmd)
                .expect("paste command")
                .1
                .split_once("\n}\n")
                .expect("paste command end")
                .0;
            let paste_pos = body
                .find("paste_operation_access()?")
                .expect("paste command must acquire PASTE_OPERATION");
            let clip_pos = body
                .find("clipboard_write_access()?")
                .expect("paste command must acquire CLIPBOARD_ACCESS");
            assert!(
                paste_pos < clip_pos,
                "{paste_cmd} must acquire PASTE_OPERATION before CLIPBOARD_ACCESS"
            );
        }
    }

    #[test]
    fn window_positioning_falls_back_to_primary_work_area_center_when_anchor_and_cursor_missing() {
        let work_area = ScreenRect::new(16, 16, 1904, 1024);

        // Quick 模式下 preferred_anchor 与 cursor_position 均不可用：不报错，回退到主屏工作区中心。
        let (quick_anchor, quick_monitor_point) =
            resolve_window_anchor_and_monitor_point(WindowMode::Quick, None, None, None);
        assert_eq!(quick_anchor, None);
        assert_eq!(quick_monitor_point, None);
        let (quick_size, _, quick_pos) =
            resolve_window_layout(WindowMode::Quick, quick_anchor, work_area, 1.0);
        assert_eq!(quick_pos, center_window_in_work_area(quick_size, work_area));
        assert!(quick_pos.x >= work_area.left);
        assert!(quick_pos.y >= work_area.top);
        assert!(quick_pos.x + quick_size.width <= work_area.right);
        assert!(quick_pos.y + quick_size.height <= work_area.bottom);

        // Library 模式下 cursor_position 不可用：同样回退到主屏工作区中心。
        let (lib_anchor, lib_monitor_point) =
            resolve_window_anchor_and_monitor_point(WindowMode::Library, None, None, None);
        assert_eq!(lib_anchor, None);
        assert_eq!(lib_monitor_point, None);
        let (lib_size, _, lib_pos) =
            resolve_window_layout(WindowMode::Library, lib_anchor, work_area, 1.5);
        assert_eq!(lib_pos, center_window_in_work_area(lib_size, work_area));

        // 存在有效 cursor 时仍按原逻辑定位到光标附近而非居中。
        let pointer = ScreenPoint::new(100, 120);
        let (ptr_anchor, ptr_monitor_point) =
            resolve_window_anchor_and_monitor_point(WindowMode::Quick, None, Some(pointer), None);
        assert_eq!(ptr_anchor, Some(ScreenRect::from_point(pointer)));
        assert_eq!(ptr_monitor_point, Some(pointer));
        let (ptr_size, _, ptr_pos) =
            resolve_window_layout(WindowMode::Quick, ptr_anchor, work_area, 1.0);
        assert_ne!(ptr_pos, center_window_in_work_area(ptr_size, work_area));
    }

    #[test]
    fn end_session_wparam_gates_clean_shutdown_preparation() {
        assert!(!end_session_should_prepare_shutdown(0));
        assert!(end_session_should_prepare_shutdown(1));
    }

    #[test]
    fn clipboard_exhaustion_warning_includes_format_and_owner_without_content() {
        let with_both = format_clipboard_exhaustion_warning(
            "required-format-read",
            ClipboardExhaustionOutcome::Dropped,
            Some("text"),
            Some("WeChat"),
        );
        assert_eq!(
            with_both,
            "剪贴板读取重试耗尽: reason=required-format-read; outcome=dropped; format=text; owner=WeChat"
        );

        let without_format = format_clipboard_exhaustion_warning(
            "clipboard-open",
            ClipboardExhaustionOutcome::RetryScheduled,
            None,
            Some("Excel"),
        );
        assert_eq!(
            without_format,
            "剪贴板读取重试耗尽: reason=clipboard-open; outcome=retry_scheduled; owner=Excel"
        );

        let minimal = format_clipboard_exhaustion_warning(
            "sequence-changed",
            ClipboardExhaustionOutcome::Superseded,
            None,
            Some("   "),
        );
        assert_eq!(
            minimal,
            "剪贴板读取重试耗尽: reason=sequence-changed; outcome=superseded"
        );
    }
}
