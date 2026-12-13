// ToastHost.cs - claude-code-toast v2, Windows-side renderer.
//
// Compiled at runtime by Windows PowerShell 5.1 through Add-Type (.NET Framework csc).
// C# 5 only: no string interpolation, no null-conditional operators, no expression-bodied
// members, no nameof, no out var, no tuples, no pattern matching, no auto-property initializers.
// Keep this file ASCII: it is read as UTF-8 by toast.ps1, but escapes are used for non-ASCII glyphs.

using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Globalization;
using System.IO;
using System.Media;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace ClaudeToast
{
    // ------------------------------------------------------------------ native

    internal static class Native
    {
        public const int ULW_ALPHA = 2;
        public const byte AC_SRC_ALPHA = 1;
        public const int ACCENT_ENABLE_BLURBEHIND = 3;
        public const int WCA_ACCENT_POLICY = 19;
        public const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
        public const int DWMWCP_ROUND = 2;
        public const uint GW_OWNER = 4;
        public const uint MONITOR_DEFAULTTONEAREST = 2;
        public const int MDT_EFFECTIVE_DPI = 0;
        public const int LOGPIXELSX = 88;
        public const int SW_RESTORE = 9;
        public const byte VK_MENU = 0x12;
        public const uint KEYEVENTF_KEYUP = 0x0002;

        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [StructLayout(LayoutKind.Sequential)]
        public struct POINT
        {
            public int X;
            public int Y;

            public POINT(int x, int y)
            {
                X = x;
                Y = y;
            }
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct SIZE
        {
            public int cx;
            public int cy;

            public SIZE(int width, int height)
            {
                cx = width;
                cy = height;
            }
        }

        [StructLayout(LayoutKind.Sequential, Pack = 1)]
        public struct BLENDFUNCTION
        {
            public byte BlendOp;
            public byte BlendFlags;
            public byte SourceConstantAlpha;
            public byte AlphaFormat;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct BITMAPINFOHEADER
        {
            public int biSize;
            public int biWidth;
            public int biHeight;
            public short biPlanes;
            public short biBitCount;
            public int biCompression;
            public int biSizeImage;
            public int biXPelsPerMeter;
            public int biYPelsPerMeter;
            public int biClrUsed;
            public int biClrImportant;
        }

        // 32-bit DIBs have no colour table, so the header alone is passed to CreateDIBSection.
        [StructLayout(LayoutKind.Sequential)]
        public struct BITMAPINFO
        {
            public BITMAPINFOHEADER bmiHeader;
            public uint bmiColors;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct AccentPolicy
        {
            public int AccentState;
            public int AccentFlags;
            public int GradientColor;
            public int AnimationId;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct WindowCompositionAttributeData
        {
            public int Attribute;
            public IntPtr Data;
            public int SizeOfData;
        }

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr hdcDst, ref POINT pptDst, ref SIZE psize, IntPtr hdcSrc, ref POINT pptSrc, int crKey, ref BLENDFUNCTION pblend, int dwFlags);

        [DllImport("user32.dll")]
        public static extern IntPtr GetDC(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);

        [DllImport("gdi32.dll")]
        public static extern IntPtr CreateCompatibleDC(IntPtr hdc);

        [DllImport("gdi32.dll")]
        public static extern bool DeleteDC(IntPtr hdc);

        [DllImport("gdi32.dll")]
        public static extern IntPtr SelectObject(IntPtr hdc, IntPtr hgdiobj);

        [DllImport("gdi32.dll")]
        public static extern bool DeleteObject(IntPtr hObject);

        [DllImport("gdi32.dll", SetLastError = true)]
        public static extern IntPtr CreateDIBSection(IntPtr hdc, ref BITMAPINFO pbmi, uint usage, out IntPtr ppvBits, IntPtr hSection, uint offset);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        [DllImport("shcore.dll")]
        public static extern int SetProcessDpiAwareness(int value);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();

        [DllImport("shcore.dll")]
        public static extern int GetProcessDpiAwareness(IntPtr hprocess, out int value);

        [DllImport("shcore.dll")]
        public static extern int GetDpiForMonitor(IntPtr hmonitor, int dpiType, out uint dpiX, out uint dpiY);

        [DllImport("user32.dll")]
        public static extern uint GetDpiForSystem();

        [DllImport("gdi32.dll")]
        public static extern int GetDeviceCaps(IntPtr hdc, int index);

        [DllImport("user32.dll")]
        public static extern IntPtr MonitorFromPoint(POINT pt, uint dwFlags);

        [DllImport("user32.dll")]
        public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetWindowTextLength(IntPtr hWnd);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll")]
        public static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        public static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

        [DllImport("user32.dll")]
        public static extern int SetWindowCompositionAttribute(IntPtr hwnd, ref WindowCompositionAttributeData data);

        [DllImport("dwmapi.dll")]
        public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);
    }

    // ------------------------------------------------------------------ json

    internal static class Json
    {
        public static Dictionary<string, object> Parse(string text)
        {
            JavaScriptSerializer js = new JavaScriptSerializer();
            js.MaxJsonLength = int.MaxValue;
            return js.DeserializeObject(text) as Dictionary<string, object>;
        }

        public static string Str(Dictionary<string, object> d, string key, string fallback)
        {
            object o;
            if (d == null || !d.TryGetValue(key, out o) || o == null) return fallback;
            string s = o as string;
            if (s != null) return s;
            return Convert.ToString(o, CultureInfo.InvariantCulture);
        }

        public static double Num(Dictionary<string, object> d, string key, double fallback)
        {
            object o;
            if (d == null || !d.TryGetValue(key, out o) || o == null) return fallback;
            try
            {
                return Convert.ToDouble(o, CultureInfo.InvariantCulture);
            }
            catch (Exception)
            {
                return fallback;
            }
        }

        public static bool Bool(Dictionary<string, object> d, string key, bool fallback)
        {
            object o;
            if (d == null || !d.TryGetValue(key, out o) || o == null) return fallback;
            if (o is bool) return (bool)o;
            bool parsed;
            if (bool.TryParse(Convert.ToString(o, CultureInfo.InvariantCulture), out parsed)) return parsed;
            return fallback;
        }

        public static Dictionary<string, object> Obj(Dictionary<string, object> d, string key)
        {
            object o;
            if (d == null || !d.TryGetValue(key, out o)) return null;
            return o as Dictionary<string, object>;
        }

        // JavaScriptSerializer returns object[] for arrays; ArrayList is handled too.
        public static string[] StrArray(Dictionary<string, object> d, string key)
        {
            object o;
            if (d == null || !d.TryGetValue(key, out o)) return new string[0];
            IList list = o as IList;
            if (list == null) return new string[0];
            List<string> result = new List<string>();
            foreach (object item in list)
            {
                if (item == null) continue;
                string s = Convert.ToString(item, CultureInfo.InvariantCulture);
                if (s.Length > 0) result.Add(s);
            }
            return result.ToArray();
        }
    }

    // ------------------------------------------------------------------ themes

    internal sealed class Theme
    {
        public Color Accent;
        public Color Bg;
        public Color Text;
        public Color Timer;
        public Color Brand;
        public bool IsLight;
    }

    internal static class Themes
    {
        public static Theme Resolve(string name, Dictionary<string, object> overrides)
        {
            Theme t;
            switch (name)
            {
                case "github":
                    t = Build(new int[] { 35, 134, 54 }, new int[] { 13, 17, 23 }, new int[] { 230, 237, 243 }, new int[] { 88, 166, 255 }, new int[] { 125, 185, 130 }, false);
                    break;
                case "minimal":
                    t = Build(new int[] { 107, 114, 128 }, new int[] { 31, 41, 55 }, new int[] { 249, 250, 251 }, new int[] { 209, 213, 219 }, new int[] { 156, 163, 175 }, false);
                    break;
                case "midnight":
                    t = Build(new int[] { 59, 130, 246 }, new int[] { 2, 6, 23 }, new int[] { 226, 232, 240 }, new int[] { 245, 158, 11 }, new int[] { 147, 180, 255 }, false);
                    break;
                case "light":
                    t = Build(new int[] { 124, 58, 237 }, new int[] { 250, 250, 252 }, new int[] { 24, 24, 32 }, new int[] { 5, 150, 105 }, new int[] { 109, 40, 217 }, true);
                    break;
                default:
                    t = Build(new int[] { 124, 58, 237 }, new int[] { 15, 15, 25 }, new int[] { 240, 240, 255 }, new int[] { 52, 255, 180 }, new int[] { 220, 200, 255 }, false);
                    break;
            }

            Color c;
            if (TryParseHex(Json.Str(overrides, "accent", null), out c)) t.Accent = c;
            if (TryParseHex(Json.Str(overrides, "bg", null), out c)) t.Bg = c;
            if (TryParseHex(Json.Str(overrides, "text", null), out c)) t.Text = c;
            if (TryParseHex(Json.Str(overrides, "timer", null), out c)) t.Timer = c;
            if (TryParseHex(Json.Str(overrides, "brand", null), out c)) t.Brand = c;
            return t;
        }

        private static Theme Build(int[] accent, int[] bg, int[] text, int[] timer, int[] brand, bool isLight)
        {
            Theme t = new Theme();
            t.Accent = Color.FromArgb(accent[0], accent[1], accent[2]);
            t.Bg = Color.FromArgb(bg[0], bg[1], bg[2]);
            t.Text = Color.FromArgb(text[0], text[1], text[2]);
            t.Timer = Color.FromArgb(timer[0], timer[1], timer[2]);
            t.Brand = Color.FromArgb(brand[0], brand[1], brand[2]);
            t.IsLight = isLight;
            return t;
        }

        private static bool TryParseHex(string s, out Color c)
        {
            c = Color.Empty;
            if (s == null || s.Length != 7 || s[0] != '#') return false;
            int r;
            int g;
            int b;
            if (!int.TryParse(s.Substring(1, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out r)) return false;
            if (!int.TryParse(s.Substring(3, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out g)) return false;
            if (!int.TryParse(s.Substring(5, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out b)) return false;
            c = Color.FromArgb(r, g, b);
            return true;
        }
    }

    // ------------------------------------------------------------------ fonts and text measuring

    internal static class Fonts
    {
        private static FontFamily _family;

        public static FontFamily Family
        {
            get
            {
                if (_family == null)
                {
                    string[] names = new string[] { "Segoe UI Variable Display", "Segoe UI" };
                    foreach (string name in names)
                    {
                        try
                        {
                            _family = new FontFamily(name);
                            break;
                        }
                        catch (ArgumentException)
                        {
                            // Not installed (Segoe UI Variable is missing on Windows 10).
                        }
                    }
                    if (_family == null) _family = FontFamily.GenericSansSerif;
                }
                return _family;
            }
        }

        public static Font Make(float pixels, FontStyle style)
        {
            return new Font(Family, pixels, style, GraphicsUnit.Pixel);
        }
    }

    internal static class Measure
    {
        private static Bitmap _bitmap;
        private static Graphics _graphics;

        // Static 1x1 surface used only for MeasureString / GetHeight.
        public static Graphics G
        {
            get
            {
                if (_graphics == null)
                {
                    _bitmap = new Bitmap(1, 1);
                    _graphics = Graphics.FromImage(_bitmap);
                    _graphics.PageUnit = GraphicsUnit.Pixel;
                    _graphics.TextRenderingHint = TextRenderingHint.AntiAlias;
                }
                return _graphics;
            }
        }
    }

    // ------------------------------------------------------------------ DPI

    internal static class Dpi
    {
        private const int AwarenessUnaware = 0;
        private const int AwarenessSystem = 1;
        private const int AwarenessPerMonitor = 2;
        private const int AwarenessUnknown = -1;

        private static bool _enabled;
        private static int _awareness = AwarenessUnknown;

        // Requests per-monitor awareness, then records what the process actually has. A manifest or an earlier
        // call can already have set the awareness, in which case the requests fail and the recorded value is used.
        public static void EnableAwareness()
        {
            if (_enabled) return;
            _enabled = true;
            TrySetAwareness();
            _awareness = QueryAwareness();
        }

        private static void TrySetAwareness()
        {
            try
            {
                if (Native.SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
            }
            catch (EntryPointNotFoundException) { }
            catch (DllNotFoundException) { }

            try
            {
                if (Native.SetProcessDpiAwareness(AwarenessPerMonitor) == 0) return;
            }
            catch (EntryPointNotFoundException) { }
            catch (DllNotFoundException) { }

            try
            {
                Native.SetProcessDPIAware();
            }
            catch (EntryPointNotFoundException) { }
            catch (DllNotFoundException) { }
        }

        private static int QueryAwareness()
        {
            try
            {
                int value;
                if (Native.GetProcessDpiAwareness(IntPtr.Zero, out value) == 0) return value;
            }
            catch (EntryPointNotFoundException) { }
            catch (DllNotFoundException) { }
            return AwarenessUnknown;
        }

        // Scale factor (effective DPI / 96) that matches the awareness this process actually has. Falls back to 1.0.
        public static double ScaleFor(Screen screen)
        {
            if (_awareness == AwarenessPerMonitor) return MonitorScale(screen);
            if (_awareness == AwarenessSystem) return SystemScale();

            // Unaware, or the awareness could not be read: Windows draws the window at 96 DPI and stretches it.
            return 1.0;
        }

        // Effective DPI of the monitor the screen belongs to.
        private static double MonitorScale(Screen screen)
        {
            try
            {
                Rectangle b = screen.Bounds;
                Native.POINT centre = new Native.POINT(b.Left + b.Width / 2, b.Top + b.Height / 2);
                IntPtr monitor = Native.MonitorFromPoint(centre, Native.MONITOR_DEFAULTTONEAREST);
                uint dpiX = 0;
                uint dpiY = 0;
                if (monitor != IntPtr.Zero && Native.GetDpiForMonitor(monitor, Native.MDT_EFFECTIVE_DPI, out dpiX, out dpiY) == 0 && dpiX > 0)
                {
                    return dpiX / 96.0;
                }
            }
            catch (EntryPointNotFoundException) { }
            catch (DllNotFoundException) { }
            return 1.0;
        }

        // A system-aware process gets the DPI the system reports, not the one of each monitor.
        private static double SystemScale()
        {
            try
            {
                uint dpi = Native.GetDpiForSystem();
                if (dpi > 0) return dpi / 96.0;
            }
            catch (EntryPointNotFoundException) { }
            catch (DllNotFoundException) { }

            // Older Windows 10 builds have no GetDpiForSystem: ask the screen device context instead.
            try
            {
                IntPtr screenDc = Native.GetDC(IntPtr.Zero);
                if (screenDc != IntPtr.Zero)
                {
                    try
                    {
                        int dpi = Native.GetDeviceCaps(screenDc, Native.LOGPIXELSX);
                        if (dpi > 0) return dpi / 96.0;
                    }
                    finally
                    {
                        Native.ReleaseDC(IntPtr.Zero, screenDc);
                    }
                }
            }
            catch (EntryPointNotFoundException) { }
            catch (DllNotFoundException) { }
            return 1.0;
        }
    }

    // ------------------------------------------------------------------ payload

    internal sealed class ToastData
    {
        public string Kind;
        public string Label;
        public string Title;
        public string Body;
        public string Timer;
        public int TimerSecs;
        public bool Sticky;
        public double Duration;
        public string ThemeName;
        public Dictionary<string, object> ThemeOverrides;
        public string Position;
        public string Monitor;
        public double Opacity;
        public string Backdrop;
        public int MaxVisible;
        public string ClickAction;
        public string[] FocusProcesses;
        public string FocusHint;
        public bool SoundEnabled;
        public string SoundFile;
        public string SessionId;

        public static ToastData FromDictionary(Dictionary<string, object> d)
        {
            ToastData t = new ToastData();
            t.Kind = Json.Str(d, "kind", "info");
            t.Label = Json.Str(d, "label", "NOTIFICATION").ToUpperInvariant();
            t.Title = Json.Str(d, "title", "Claude");
            t.Body = Json.Str(d, "body", "");
            t.Timer = Json.Str(d, "timer", "");
            t.TimerSecs = (int)Math.Round(Json.Num(d, "timerSecs", -1));
            t.Duration = Json.Num(d, "duration", 6);
            t.Sticky = Json.Bool(d, "sticky", false);
            if (t.Duration <= 0) t.Sticky = true; // duration 0 means: stay until clicked
            t.ThemeName = Json.Str(d, "theme", "claude");
            t.ThemeOverrides = Json.Obj(d, "themeOverrides");
            t.Position = Json.Str(d, "position", "bottom-right");
            t.Monitor = Json.Str(d, "monitor", "primary");
            t.Opacity = Json.Num(d, "opacity", 0.92);
            t.Backdrop = Json.Str(d, "backdrop", "none");
            t.MaxVisible = Math.Max(1, (int)Json.Num(d, "maxVisible", 4));
            t.ClickAction = Json.Str(d, "clickAction", "focus");
            t.FocusProcesses = Json.StrArray(d, "focusProcesses");
            t.FocusHint = Json.Str(d, "focusHint", "");
            Dictionary<string, object> sound = Json.Obj(d, "sound");
            t.SoundEnabled = Json.Bool(sound, "enabled", true);
            t.SoundFile = Json.Str(sound, "file", null);
            t.SessionId = Json.Str(d, "sessionId", "");
            return t;
        }
    }

    internal enum ToastPhase
    {
        Entering,
        Living,
        Leaving
    }

    // ------------------------------------------------------------------ one toast window

    internal sealed class ToastForm : Form
    {
        private const int WS_EX_TOPMOST = 0x00000008;
        private const int WS_EX_NOACTIVATE = 0x08000000;
        private const int WS_EX_TOOLWINDOW = 0x00000080;
        private const int WS_EX_LAYERED = 0x00080000;
        private const int WM_MOUSEACTIVATE = 0x0021;
        private const int WM_DPICHANGED = 0x02E0;
        private const int MA_NOACTIVATE = 3;

        private readonly ToastManager _owner;
        private readonly ToastData _data;
        private readonly Theme _theme;
        private readonly float _s;
        private readonly double _bgAlpha;
        private readonly Color _kindColor;
        private readonly Color _timerColor;
        private readonly string _label;
        private readonly Font _labelFont;
        private readonly Font _titleFont;
        private readonly Font _timerFont;
        private readonly Font _bodyFont;
        private readonly Font _glyphFont;

        private float _contentX;
        private float _contentW;
        private float _labelW;
        private float _lineH;
        private int _bodyLines;
        private float _pillW;
        private float _pillH;
        private float _labelY;
        private float _titleY;
        private float _bodyY;

        private Bitmap _bitmap;
        private IntPtr _dib = IntPtr.Zero;
        private IntPtr _memDc = IntPtr.Zero;
        private IntPtr _oldBitmap = IntPtr.Zero;
        private bool _rendered;
        private int _renderedBarPx = -1;
        private bool _renderedHover;
        private int _lastX = int.MinValue;
        private int _lastY = int.MinValue;
        private int _lastAlpha = -1;

        public long Seq;
        public string GroupKey;
        public Rectangle WorkArea;
        public string Position;
        public bool IsTop;
        public double ScaleFactor;
        public int PxWidth;
        public int PxHeight;
        public int MaxVisible;
        public double TargetX;
        public double TargetY;
        public double PosX;
        public double PosY;
        public ToastPhase Phase;
        public double Fade;
        public double RemainingMs;
        public double DurationMs;
        public bool Sticky;
        public string SessionId;
        public bool IsHovered;
        public bool Done;

        public ToastForm(ToastManager owner, ToastData data, Screen screen, double scale, long seq)
        {
            _owner = owner;
            _data = data;
            _theme = Themes.Resolve(data.ThemeName, data.ThemeOverrides);
            _s = (float)scale;
            ScaleFactor = scale;
            Seq = seq;
            Position = string.IsNullOrEmpty(data.Position) ? "bottom-right" : data.Position;
            IsTop = Position.StartsWith("top", StringComparison.OrdinalIgnoreCase);
            WorkArea = screen.WorkingArea;
            GroupKey = screen.DeviceName + "|" + Position;
            MaxVisible = data.MaxVisible;
            Sticky = data.Sticky;
            SessionId = data.SessionId ?? "";
            DurationMs = data.Duration * 1000.0;
            RemainingMs = DurationMs;
            Phase = ToastPhase.Entering;
            _bgAlpha = Clamp(data.Opacity, 0.3, 1.0);
            _label = data.Label.ToUpperInvariant();
            _kindColor = KindColorFor(data.Kind, _theme);
            _timerColor = TimerColorFor(data.TimerSecs, _theme);

            _labelFont = Fonts.Make(10.5f * _s, FontStyle.Bold);
            _titleFont = Fonts.Make(15.5f * _s, FontStyle.Bold);
            _timerFont = Fonts.Make(12f * _s, FontStyle.Bold);
            _bodyFont = Fonts.Make(12.5f * _s, FontStyle.Regular);
            _glyphFont = Fonts.Make(15f * _s, FontStyle.Bold);

            ComputeLayout();

            this.FormBorderStyle = System.Windows.Forms.FormBorderStyle.None;
            this.ShowInTaskbar = false;
            this.StartPosition = System.Windows.Forms.FormStartPosition.Manual;
            this.AutoScaleMode = System.Windows.Forms.AutoScaleMode.None;
            this.TopMost = true;
            this.Size = new Size(PxWidth, PxHeight);
        }

        // ---- public surface used by ToastManager

        public bool IsLeaving
        {
            get { return Phase == ToastPhase.Leaving; }
        }

        // A repeat only when it comes from the same session and has the same stickiness: two sessions in one project
        // with the same prompt keep separate toasts, so dismissing one session never clears the other's.
        public bool Matches(ToastData other)
        {
            if (other == null) return false;
            return Sticky == other.Sticky
                && string.Equals(SessionId, other.SessionId ?? "", StringComparison.Ordinal)
                && string.Equals(_data.Title, other.Title, StringComparison.Ordinal)
                && string.Equals(_data.Label, other.Label, StringComparison.Ordinal)
                && string.Equals(_data.Body, other.Body, StringComparison.Ordinal);
        }

        public void ResetRemaining()
        {
            if (!Sticky) RemainingMs = DurationMs;
        }

        public void BeginLeave()
        {
            if (Phase != ToastPhase.Leaving) Phase = ToastPhase.Leaving;
        }

        // Advances the fade and the auto-dismiss countdown. The countdown pauses while the cursor is over the toast.
        public void Step(double dtMs, Point cursor)
        {
            if (Phase != ToastPhase.Leaving)
            {
                Rectangle bounds = new Rectangle((int)Math.Round(PosX), (int)Math.Round(PosY), PxWidth, PxHeight);
                IsHovered = bounds.Contains(cursor);
            }

            switch (Phase)
            {
                case ToastPhase.Entering:
                    Fade += dtMs / 180.0;
                    if (Fade >= 1.0)
                    {
                        Fade = 1.0;
                        Phase = ToastPhase.Living;
                    }
                    break;
                case ToastPhase.Living:
                    if (!Sticky && !IsHovered)
                    {
                        RemainingMs -= dtMs;
                        if (RemainingMs <= 0) BeginLeave();
                    }
                    break;
                case ToastPhase.Leaving:
                    Fade -= dtMs / 160.0;
                    if (Fade <= 0)
                    {
                        Fade = 0;
                        Done = true;
                    }
                    break;
            }
        }

        public int ByteAlpha()
        {
            double f = Clamp(Fade, 0.0, 1.0);
            if (Phase == ToastPhase.Entering) f = 1 - Math.Pow(1 - f, 3); // ease-out cubic
            return (int)Math.Round(255 * f);
        }

        // Pushes the frame to the screen. Re-renders only when the content (progress bar, hover) changed.
        public void Present(int x, int y, int alpha)
        {
            if (IsDisposed) return;
            if (_bitmap == null) CreateLayer();
            int a = Math.Max(0, Math.Min(255, alpha));
            int barPx = BarPixels();
            bool contentChanged = !_rendered || barPx != _renderedBarPx || IsHovered != _renderedHover;
            if (contentChanged) Render(barPx);
            if (!contentChanged && x == _lastX && y == _lastY && a == _lastAlpha) return;
            PushLayer(x, y, a);
        }

        public void CloseNow()
        {
            try
            {
                if (!IsDisposed) Close();
            }
            catch (Exception) { }
            try
            {
                if (!IsDisposed) Dispose();
            }
            catch (Exception) { }
        }

        // ---- layout

        private void ComputeLayout()
        {
            Graphics g = Measure.G;
            float s = _s;
            float pad = 16 * s;
            _contentX = pad + 30 * s + 12 * s;
            PxWidth = (int)Math.Round(380 * s);
            _contentW = PxWidth - _contentX - pad;

            _pillW = 0;
            _pillH = 0;
            if (!string.IsNullOrEmpty(_data.Timer))
            {
                SizeF ts = g.MeasureString(_data.Timer, _timerFont);
                _pillW = ts.Width + 14 * s;
                _pillH = 18 * s;
            }
            _labelW = _contentW - (_pillW > 0 ? _pillW + 8 * s : 0);

            _lineH = _bodyFont.GetHeight(g);
            _bodyLines = 0;
            if (!string.IsNullOrEmpty(_data.Body))
            {
                SizeF bs = g.MeasureString(_data.Body, _bodyFont, (int)Math.Ceiling(_contentW));
                int lines = (int)Math.Ceiling(bs.Height / _lineH - 0.01f);
                _bodyLines = Math.Max(1, Math.Min(3, lines));
            }

            _labelY = 14 * s;
            _titleY = _labelY + 14 * s + 2 * s;
            _bodyY = _titleY + 22 * s + 2 * s;

            float height = 14 * s + 14 * s + 2 * s + 22 * s + 15 * s;
            if (_bodyLines > 0) height += 2 * s + _bodyLines * _lineH;
            PxHeight = (int)Math.Ceiling(height);
        }

        // ---- rendering

        private void CreateLayer()
        {
            IntPtr screenDc = Native.GetDC(IntPtr.Zero);
            try
            {
                Native.BITMAPINFO info = new Native.BITMAPINFO();
                info.bmiHeader.biSize = 40;
                info.bmiHeader.biWidth = PxWidth;
                info.bmiHeader.biHeight = -PxHeight; // negative: top-down rows
                info.bmiHeader.biPlanes = 1;
                info.bmiHeader.biBitCount = 32;
                info.bmiHeader.biCompression = 0;
                IntPtr bits;
                _dib = Native.CreateDIBSection(screenDc, ref info, 0, out bits, IntPtr.Zero, 0);
                if (_dib == IntPtr.Zero || bits == IntPtr.Zero) throw new InvalidOperationException("CreateDIBSection failed");
                _memDc = Native.CreateCompatibleDC(screenDc);
                _oldBitmap = Native.SelectObject(_memDc, _dib);
                // Premultiplied ARGB over the DIB memory: UpdateLayeredWindow expects premultiplied pixels.
                _bitmap = new Bitmap(PxWidth, PxHeight, PxWidth * 4, PixelFormat.Format32bppPArgb, bits);
            }
            finally
            {
                Native.ReleaseDC(IntPtr.Zero, screenDc);
            }
        }

        private void ReleaseLayer()
        {
            if (_bitmap != null)
            {
                _bitmap.Dispose();
                _bitmap = null;
            }
            if (_memDc != IntPtr.Zero)
            {
                if (_oldBitmap != IntPtr.Zero) Native.SelectObject(_memDc, _oldBitmap);
                Native.DeleteDC(_memDc);
                _memDc = IntPtr.Zero;
            }
            if (_dib != IntPtr.Zero)
            {
                Native.DeleteObject(_dib);
                _dib = IntPtr.Zero;
            }
        }

        private void Render(int barPx)
        {
            using (Graphics g = Graphics.FromImage(_bitmap))
            {
                g.PageUnit = GraphicsUnit.Pixel;
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.TextRenderingHint = TextRenderingHint.AntiAlias;
                g.Clear(Color.Transparent);
                DrawFrame(g, barPx);
            }
            _rendered = true;
            _renderedBarPx = barPx;
            _renderedHover = IsHovered;
        }

        private void DrawFrame(Graphics g, int barPx)
        {
            float s = _s;
            float w = PxWidth;
            float h = PxHeight;
            float r = 12 * s;
            float pad = 16 * s;
            Theme t = _theme;

            using (GraphicsPath path = RoundRect(0, 0, w, h, r))
            {
                using (SolidBrush bg = new SolidBrush(Color.FromArgb((int)Math.Round(_bgAlpha * 255), t.Bg)))
                {
                    g.FillPath(bg, path);
                }

                if (!t.IsLight)
                {
                    RectangleF sheen = new RectangleF(0, 0, w, h * 0.45f);
                    g.SetClip(path);
                    using (LinearGradientBrush sb = new LinearGradientBrush(sheen, Color.FromArgb(16, 255, 255, 255), Color.FromArgb(0, 255, 255, 255), LinearGradientMode.Vertical))
                    {
                        g.FillRectangle(sb, sheen);
                    }
                    g.ResetClip();
                }

                if (!Sticky && barPx >= 1)
                {
                    float barH = 3 * s;
                    RectangleF bar = new RectangleF(0, h - barH, barPx, barH);
                    g.SetClip(path);
                    using (LinearGradientBrush gb = new LinearGradientBrush(bar, t.Accent, Color.FromArgb(120, t.Accent), LinearGradientMode.Horizontal))
                    {
                        g.FillRectangle(gb, bar);
                    }
                    g.ResetClip();
                }

                int borderAlpha = t.IsLight ? (IsHovered ? 50 : 28) : (IsHovered ? 70 : 36);
                Color borderColor = t.IsLight ? Color.FromArgb(borderAlpha, 0, 0, 0) : Color.FromArgb(borderAlpha, 255, 255, 255);
                using (GraphicsPath borderPath = RoundRect(0.5f, 0.5f, w - 1, h - 1, r - 0.5f))
                using (Pen border = new Pen(borderColor, 1f))
                {
                    g.DrawPath(border, borderPath);
                }
            }

            // Icon: filled disc with a ring, glyph in the kind colour.
            float d = 30 * s;
            float ix = pad;
            float iy = pad;
            using (SolidBrush disc = new SolidBrush(Color.FromArgb(45, _kindColor)))
            {
                g.FillEllipse(disc, ix, iy, d, d);
            }
            float ringW = 1.5f * s;
            using (Pen ring = new Pen(Color.FromArgb(170, _kindColor), ringW))
            {
                g.DrawEllipse(ring, ix + ringW / 2, iy + ringW / 2, d - ringW, d - ringW);
            }
            DrawGlyph(g, ix, iy, d);

            // Row 1: label and, when present, the timer pill on the right.
            using (SolidBrush labelBrush = new SolidBrush(_kindColor))
            using (StringFormat labelFormat = new StringFormat())
            {
                labelFormat.Alignment = StringAlignment.Near;
                labelFormat.LineAlignment = StringAlignment.Near;
                labelFormat.FormatFlags = StringFormatFlags.NoWrap;
                g.DrawString(_label, _labelFont, labelBrush, new RectangleF(_contentX, _labelY, _labelW, 14 * s), labelFormat);
            }

            if (_pillW > 0)
            {
                float px = w - pad - _pillW;
                float py = _labelY + (14 * s - _pillH) / 2;
                using (GraphicsPath pill = RoundRect(px, py, _pillW, _pillH, _pillH / 2))
                using (SolidBrush pillBrush = new SolidBrush(Color.FromArgb(38, _timerColor)))
                {
                    g.FillPath(pillBrush, pill);
                }
                using (SolidBrush timerBrush = new SolidBrush(_timerColor))
                using (StringFormat timerFormat = new StringFormat())
                {
                    timerFormat.Alignment = StringAlignment.Center;
                    timerFormat.LineAlignment = StringAlignment.Center;
                    timerFormat.FormatFlags = StringFormatFlags.NoWrap;
                    g.DrawString(_data.Timer, _timerFont, timerBrush, new RectangleF(px, py, _pillW, _pillH), timerFormat);
                }
            }

            // Row 2: title, one line.
            using (SolidBrush titleBrush = new SolidBrush(t.Text))
            using (StringFormat titleFormat = new StringFormat())
            {
                titleFormat.Trimming = StringTrimming.EllipsisCharacter;
                titleFormat.FormatFlags = StringFormatFlags.NoWrap;
                titleFormat.LineAlignment = StringAlignment.Near;
                g.DrawString(_data.Title, _titleFont, titleBrush, new RectangleF(_contentX, _titleY, _contentW, 22 * s), titleFormat);
            }

            // Row 3: body, up to three lines.
            if (_bodyLines > 0)
            {
                using (SolidBrush bodyBrush = new SolidBrush(Color.FromArgb(190, t.Text)))
                using (StringFormat bodyFormat = new StringFormat())
                {
                    bodyFormat.Trimming = StringTrimming.EllipsisWord;
                    bodyFormat.FormatFlags = StringFormatFlags.LineLimit;
                    g.DrawString(_data.Body, _bodyFont, bodyBrush, new RectangleF(_contentX, _bodyY, _contentW, _bodyLines * _lineH), bodyFormat);
                }
            }
        }

        private void DrawGlyph(Graphics g, float x, float y, float d)
        {
            float cx = x + d / 2;
            float cy = y + d / 2;
            if (_data.Kind == "done" || _data.Kind == "subagent")
            {
                PointF[] points = new PointF[]
                {
                    new PointF(cx - 0.27f * d, cy + 0.02f * d),
                    new PointF(cx - 0.06f * d, cy + 0.21f * d),
                    new PointF(cx + 0.28f * d, cy - 0.19f * d)
                };
                using (Pen check = new Pen(_kindColor, 2.2f * _s))
                {
                    check.StartCap = LineCap.Round;
                    check.EndCap = LineCap.Round;
                    check.LineJoin = LineJoin.Round;
                    g.DrawLines(check, points);
                }
                return;
            }

            string glyph;
            switch (_data.Kind)
            {
                case "permission":
                    glyph = "!";
                    break;
                case "input":
                    glyph = "?";
                    break;
                case "error":
                    glyph = "\u00D7";
                    break;
                default:
                    glyph = "i";
                    break;
            }
            using (SolidBrush brush = new SolidBrush(_kindColor))
            using (StringFormat format = new StringFormat())
            {
                format.Alignment = StringAlignment.Center;
                format.LineAlignment = StringAlignment.Center;
                g.DrawString(glyph, _glyphFont, brush, new RectangleF(x, y, d, d), format);
            }
        }

        private int BarPixels()
        {
            if (Sticky || DurationMs <= 0) return 0;
            double frac = Clamp(RemainingMs / DurationMs, 0.0, 1.0);
            return (int)Math.Round(PxWidth * frac);
        }

        private void PushLayer(int x, int y, int alpha)
        {
            IntPtr screenDc = Native.GetDC(IntPtr.Zero);
            try
            {
                Native.POINT dst = new Native.POINT(x, y);
                Native.SIZE size = new Native.SIZE(PxWidth, PxHeight);
                Native.POINT src = new Native.POINT(0, 0);
                Native.BLENDFUNCTION blend = new Native.BLENDFUNCTION();
                blend.BlendOp = 0;
                blend.BlendFlags = 0;
                blend.SourceConstantAlpha = (byte)alpha;
                blend.AlphaFormat = Native.AC_SRC_ALPHA;
                Native.UpdateLayeredWindow(Handle, screenDc, ref dst, ref size, _memDc, ref src, 0, ref blend, Native.ULW_ALPHA);
            }
            finally
            {
                Native.ReleaseDC(IntPtr.Zero, screenDc);
            }
            _lastX = x;
            _lastY = y;
            _lastAlpha = alpha;
        }

        private static GraphicsPath RoundRect(float x, float y, float w, float h, float r)
        {
            GraphicsPath gp = new GraphicsPath();
            float d = r * 2;
            if (d <= 0)
            {
                gp.AddRectangle(new RectangleF(x, y, w, h));
                return gp;
            }
            gp.AddArc(x, y, d, d, 180, 90);
            gp.AddArc(x + w - d, y, d, d, 270, 90);
            gp.AddArc(x + w - d, y + h - d, d, d, 0, 90);
            gp.AddArc(x, y + h - d, d, d, 90, 90);
            gp.CloseFigure();
            return gp;
        }

        private static Color KindColorFor(string kind, Theme t)
        {
            switch (kind)
            {
                case "done":
                case "subagent":
                    return t.IsLight ? t.Accent : Lighten(t.Accent, 0.25);
                case "permission":
                    return Color.FromArgb(245, 158, 11);
                case "input":
                    return Color.FromArgb(56, 189, 248);
                case "error":
                    return Color.FromArgb(248, 113, 113);
                default:
                    return t.Brand;
            }
        }

        private static Color TimerColorFor(int secs, Theme t)
        {
            if (secs < 60) return t.Timer;
            if (secs < 300) return Color.FromArgb(251, 191, 36);
            return Color.FromArgb(248, 113, 113);
        }

        private static Color Lighten(Color c, double amount)
        {
            int r = c.R + (int)Math.Round((255 - c.R) * amount);
            int g = c.G + (int)Math.Round((255 - c.G) * amount);
            int b = c.B + (int)Math.Round((255 - c.B) * amount);
            return Color.FromArgb(r, g, b);
        }

        private static double Clamp(double v, double lo, double hi)
        {
            if (double.IsNaN(v)) return lo;
            return Math.Max(lo, Math.Min(hi, v));
        }

        // ---- input

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            if (Phase == ToastPhase.Leaving) return;
            if (e.Button == MouseButtons.Left)
            {
                if (string.Equals(_data.ClickAction, "focus", StringComparison.OrdinalIgnoreCase))
                {
                    WindowFocus.FocusApp(_data.FocusProcesses, _data.FocusHint);
                }
                _owner.Dismiss(this);
            }
            else if (e.Button == MouseButtons.Right)
            {
                _owner.Dismiss(this);
            }
            else if (e.Button == MouseButtons.Middle)
            {
                _owner.DismissAll();
            }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_MOUSEACTIVATE)
            {
                m.Result = (IntPtr)MA_NOACTIVATE;
                return;
            }
            if (m.Msg == WM_DPICHANGED) return;
            base.WndProc(ref m);
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ExStyle |= WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_LAYERED;
                return cp;
            }
        }

        protected override bool ShowWithoutActivation
        {
            get { return true; }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            if (string.Equals(_data.Backdrop, "blur", StringComparison.OrdinalIgnoreCase)) ApplyBlur();
        }

        // Experimental: DWM blur-behind plus rounded corners. Failures are ignored.
        private void ApplyBlur()
        {
            try
            {
                int pref = Native.DWMWCP_ROUND;
                Native.DwmSetWindowAttribute(Handle, Native.DWMWA_WINDOW_CORNER_PREFERENCE, ref pref, 4);
            }
            catch (EntryPointNotFoundException) { }
            catch (DllNotFoundException) { }

            try
            {
                Color tint = _theme.Bg;
                uint argb = 0x99000000u | ((uint)tint.B << 16) | ((uint)tint.G << 8) | (uint)tint.R;
                Native.AccentPolicy accent = new Native.AccentPolicy();
                accent.AccentState = Native.ACCENT_ENABLE_BLURBEHIND;
                accent.AccentFlags = 2;
                accent.GradientColor = unchecked((int)argb);
                accent.AnimationId = 0;
                int size = Marshal.SizeOf(typeof(Native.AccentPolicy));
                IntPtr ptr = Marshal.AllocHGlobal(size);
                try
                {
                    Marshal.StructureToPtr(accent, ptr, false);
                    Native.WindowCompositionAttributeData data = new Native.WindowCompositionAttributeData();
                    data.Attribute = Native.WCA_ACCENT_POLICY;
                    data.Data = ptr;
                    data.SizeOfData = size;
                    Native.SetWindowCompositionAttribute(Handle, ref data);
                }
                finally
                {
                    Marshal.FreeHGlobal(ptr);
                }
            }
            catch (EntryPointNotFoundException) { }
            catch (DllNotFoundException) { }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                ReleaseLayer();
                _labelFont.Dispose();
                _titleFont.Dispose();
                _timerFont.Dispose();
                _bodyFont.Dispose();
                _glyphFont.Dispose();
            }
            base.Dispose(disposing);
        }
    }

    // ------------------------------------------------------------------ stacking and animation

    internal sealed class ToastManager : IDisposable
    {
        private const double MarginDip = 16;
        private const double GapDip = 10;
        private const double OffsetDip = 16;

        private readonly List<ToastForm> _toasts = new List<ToastForm>();
        private readonly System.Windows.Forms.Timer _timer;
        private readonly Stopwatch _clock = Stopwatch.StartNew();
        private double _last;
        private long _seq;
        private bool _disposed;

        public ToastManager()
        {
            _timer = new System.Windows.Forms.Timer();
            _timer.Interval = 15;
            _timer.Tick += OnTick;
        }

        public int Count
        {
            get { return _toasts.Count; }
        }

        // Returns true when a new toast was created. A repeat of a toast that is already on screen only restarts its countdown.
        public bool Add(ToastData data)
        {
            foreach (ToastForm existing in _toasts)
            {
                if (!existing.IsLeaving && existing.Matches(data))
                {
                    existing.ResetRemaining();
                    return false;
                }
            }

            Screen screen = ResolveScreen(data.Monitor);
            double scale = Dpi.ScaleFor(screen);
            ToastForm toast = new ToastForm(this, data, screen, scale, ++_seq);
            _toasts.Add(toast);
            Relayout();

            // A new toast starts a little away from its anchor and slides into place.
            toast.PosX = toast.TargetX;
            toast.PosY = toast.IsTop ? toast.TargetY - OffsetDip * scale : toast.TargetY + OffsetDip * scale;
            toast.Location = new Point((int)Math.Round(toast.PosX), (int)Math.Round(toast.PosY));
            toast.Show();
            toast.Present((int)Math.Round(toast.PosX), (int)Math.Round(toast.PosY), 0);

            EnforceMaxVisible(toast);

            if (!_timer.Enabled)
            {
                _last = _clock.Elapsed.TotalMilliseconds;
                _timer.Start();
            }
            return true;
        }

        public void Dismiss(ToastForm toast)
        {
            toast.BeginLeave();
        }

        public void DismissAll()
        {
            foreach (ToastForm t in _toasts)
            {
                t.BeginLeave();
            }
        }

        // Clears the sticky toasts that belong to one session, e.g. permission prompts that have been answered.
        public void DismissSession(string sessionId)
        {
            if (string.IsNullOrEmpty(sessionId)) return;
            foreach (ToastForm t in _toasts)
            {
                if (!t.IsLeaving && t.Sticky && string.Equals(t.SessionId, sessionId, StringComparison.Ordinal))
                {
                    t.BeginLeave();
                }
            }
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            _timer.Stop();
            _timer.Dispose();
            foreach (ToastForm t in _toasts.ToArray())
            {
                t.CloseNow();
            }
            _toasts.Clear();
        }

        private static Screen ResolveScreen(string monitor)
        {
            if (string.IsNullOrEmpty(monitor) || monitor == "primary") return Screen.PrimaryScreen;
            if (monitor == "cursor") return Screen.FromPoint(Cursor.Position);
            int index;
            if (int.TryParse(monitor, NumberStyles.Integer, CultureInfo.InvariantCulture, out index)
                && index >= 0 && index < Screen.AllScreens.Length)
            {
                return Screen.AllScreens[index];
            }
            return Screen.PrimaryScreen;
        }

        // Keeps at most MaxVisible live toasts per group. Non-sticky toasts go first; the new toast is never the victim.
        private void EnforceMaxVisible(ToastForm added)
        {
            List<ToastForm> group = new List<ToastForm>();
            foreach (ToastForm t in _toasts)
            {
                if (t.GroupKey == added.GroupKey && !t.IsLeaving && t != added) group.Add(t);
            }
            int live = group.Count + 1;
            while (live > added.MaxVisible && group.Count > 0)
            {
                ToastForm victim = null;
                foreach (ToastForm t in group)
                {
                    if (!t.Sticky)
                    {
                        victim = t;
                        break;
                    }
                }
                if (victim == null) victim = group[0];
                victim.BeginLeave();
                group.Remove(victim);
                live -= 1;
            }
        }

        // Newest toast sits closest to the anchor; older ones stack away from it.
        private void Relayout()
        {
            Dictionary<string, List<ToastForm>> groups = new Dictionary<string, List<ToastForm>>();
            foreach (ToastForm t in _toasts)
            {
                List<ToastForm> list;
                if (!groups.TryGetValue(t.GroupKey, out list))
                {
                    list = new List<ToastForm>();
                    groups[t.GroupKey] = list;
                }
                list.Add(t);
            }

            foreach (List<ToastForm> list in groups.Values)
            {
                ToastForm first = list[0];
                Rectangle wa = first.WorkArea;
                double scale = first.ScaleFactor;
                double margin = MarginDip * scale;
                double gap = GapDip * scale;

                if (!first.IsTop)
                {
                    double edge = wa.Bottom - margin;
                    for (int i = list.Count - 1; i >= 0; i -= 1)
                    {
                        ToastForm t = list[i];
                        double y = edge - t.PxHeight;
                        t.TargetY = y;
                        edge = y - gap;
                    }
                }
                else
                {
                    double edge = wa.Top + margin;
                    for (int i = list.Count - 1; i >= 0; i -= 1)
                    {
                        ToastForm t = list[i];
                        t.TargetY = edge;
                        edge += t.PxHeight + gap;
                    }
                }

                foreach (ToastForm t in list)
                {
                    if (t.Position.EndsWith("left", StringComparison.OrdinalIgnoreCase))
                    {
                        t.TargetX = wa.Left + margin;
                    }
                    else if (t.Position.EndsWith("center", StringComparison.OrdinalIgnoreCase))
                    {
                        t.TargetX = wa.Left + (wa.Width - t.PxWidth) / 2.0;
                    }
                    else
                    {
                        t.TargetX = wa.Right - margin - t.PxWidth;
                    }
                }
            }
        }

        private void OnTick(object sender, EventArgs e)
        {
            double now = _clock.Elapsed.TotalMilliseconds;
            double dt = Math.Max(0, Math.Min(250, now - _last));
            _last = now;

            Point cursor = Cursor.Position;
            foreach (ToastForm t in _toasts.ToArray())
            {
                t.Step(dt, cursor);
            }

            bool removed = false;
            for (int i = _toasts.Count - 1; i >= 0; i -= 1)
            {
                ToastForm t = _toasts[i];
                if (!t.Done) continue;
                _toasts.RemoveAt(i);
                t.CloseNow();
                removed = true;
            }
            if (removed) Relayout();

            double k = 1 - Math.Exp(-dt / 70.0);
            foreach (ToastForm t in _toasts)
            {
                t.PosX += (t.TargetX - t.PosX) * k;
                t.PosY += (t.TargetY - t.PosY) * k;
                t.Present((int)Math.Round(t.PosX), (int)Math.Round(t.PosY), t.ByteAlpha());
            }

            if (_toasts.Count == 0) _timer.Stop();
        }
    }

    // ------------------------------------------------------------------ focusing the terminal

    internal static class WindowFocus
    {
        // Walks top-level windows in z-order and focuses the first one owned by a listed process,
        // preferring a window whose title contains the hint.
        public static void FocusApp(string[] processNames, string hint)
        {
            if (processNames == null || processNames.Length == 0) return;
            // Process names are cached for this walk only: PIDs are reused, so a cache kept by the long-lived daemon
            // could name the wrong process and would grow without bound.
            Dictionary<uint, string> names = new Dictionary<uint, string>();
            IntPtr firstMatch = IntPtr.Zero;
            IntPtr hintMatch = IntPtr.Zero;

            Native.EnumWindowsProc callback = delegate(IntPtr hwnd, IntPtr lParam)
            {
                if (!Native.IsWindowVisible(hwnd)) return true;
                if (Native.GetWindow(hwnd, Native.GW_OWNER) != IntPtr.Zero) return true;
                if (Native.GetWindowTextLength(hwnd) == 0) return true;
                uint pid;
                Native.GetWindowThreadProcessId(hwnd, out pid);
                string name = ProcessNameFor(pid, names);
                if (name == null || !Contains(processNames, name)) return true;
                if (firstMatch == IntPtr.Zero) firstMatch = hwnd;
                if (!string.IsNullOrEmpty(hint) && TitleOf(hwnd).IndexOf(hint, StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    hintMatch = hwnd;
                    return false;
                }
                return true;
            };
            Native.EnumWindows(callback, IntPtr.Zero);

            IntPtr target = hintMatch != IntPtr.Zero ? hintMatch : firstMatch;
            if (target == IntPtr.Zero) return;
            if (Native.IsIconic(target)) Native.ShowWindow(target, Native.SW_RESTORE);
            if (Native.SetForegroundWindow(target)) return;

            // Windows refuses focus changes from background processes. A tap of Alt usually unlocks them.
            Native.keybd_event(Native.VK_MENU, 0, 0, UIntPtr.Zero);
            Native.keybd_event(Native.VK_MENU, 0, Native.KEYEVENTF_KEYUP, UIntPtr.Zero);
            Native.SetForegroundWindow(target);
        }

        private static string ProcessNameFor(uint pid, Dictionary<uint, string> names)
        {
            string name;
            if (names.TryGetValue(pid, out name)) return name;
            name = null;
            try
            {
                using (Process p = Process.GetProcessById((int)pid))
                {
                    name = p.ProcessName;
                }
            }
            catch (Exception) { }
            if (name != null && name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            {
                name = name.Substring(0, name.Length - 4);
            }
            names[pid] = name;
            return name;
        }

        private static bool Contains(string[] list, string value)
        {
            foreach (string item in list)
            {
                if (string.Equals(item, value, StringComparison.OrdinalIgnoreCase)) return true;
            }
            return false;
        }

        private static string TitleOf(IntPtr hwnd)
        {
            int length = Native.GetWindowTextLength(hwnd);
            if (length <= 0) return "";
            StringBuilder sb = new StringBuilder(length + 1);
            Native.GetWindowText(hwnd, sb, sb.Capacity);
            return sb.ToString();
        }
    }

    // ------------------------------------------------------------------ entry points

    public static class Host
    {
        private const string DaemonMutexName = @"Local\ClaudeCodeToastDaemon";
        private const long ErrorLogLimitBytes = 256 * 1024;
        private static SoundPlayer _player;

        // Long-running mode: drains the queue directory and shows toasts until quit, idle timeout or mutex conflict.
        public static int RunDaemon(string root, int idleMinutes)
        {
            System.Threading.Mutex mutex = new System.Threading.Mutex(false, DaemonMutexName);
            bool created = false;
            try
            {
                // A daemon that is shutting down (quit or idle) still holds the mutex for a moment: wait a little
                // instead of giving up and leaving the queued toast for the next hook.
                try
                {
                    created = mutex.WaitOne(3000);
                }
                catch (System.Threading.AbandonedMutexException)
                {
                    // The previous owner died without releasing it; the mutex now belongs to this thread.
                    created = true;
                }
                if (!created)
                {
                    // Another daemon is running. toast.ps1 wrote "starting" before compiling; do not leave it behind,
                    // or hooks would hold their toasts for 30 s. The running daemon rewrites the heartbeat every few
                    // seconds anyway, so replacing the marker with plain ticks only says what is already true.
                    ReplaceStartingHeartbeat(Path.Combine(root, "daemon.heartbeat"));
                    return 0;
                }

                return RunOwnedDaemon(root, idleMinutes);
            }
            catch (Exception)
            {
                // This process owns the mutex, so no other daemon is running: a heartbeat left now (the "starting"
                // marker or this daemon's own ticks) would be a lie. Remove it before reporting the failure.
                if (created) TryDelete(Path.Combine(root, "daemon.heartbeat"));
                throw;
            }
            finally
            {
                if (created)
                {
                    try
                    {
                        mutex.ReleaseMutex();
                    }
                    catch (Exception) { }
                }
                mutex.Close();
            }
        }

        private static int RunOwnedDaemon(string root, int idleMinutes)
        {
            {
                Dpi.EnableAwareness();
                Application.EnableVisualStyles();
                Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
                Application.ThreadException += delegate(object sender, System.Threading.ThreadExceptionEventArgs e)
                {
                    LogError(root, e.Exception);
                };

                Directory.CreateDirectory(Path.Combine(root, "queue"));
                string heartbeat = Path.Combine(root, "daemon.heartbeat");
                WriteHeartbeat(heartbeat);

                ToastManager manager = new ToastManager();
                Stopwatch activity = Stopwatch.StartNew();

                System.Windows.Forms.Timer poll = new System.Windows.Forms.Timer();
                poll.Interval = 150;
                poll.Tick += delegate
                {
                    try
                    {
                        if (DrainQueue(root, manager, activity)) Application.ExitThread();
                    }
                    catch (Exception ex)
                    {
                        LogError(root, ex);
                    }
                };

                System.Windows.Forms.Timer beat = new System.Windows.Forms.Timer();
                beat.Interval = 4000;
                beat.Tick += delegate
                {
                    try
                    {
                        WriteHeartbeat(heartbeat);
                        if (manager.Count > 0) activity.Restart();
                        else if (idleMinutes > 0 && activity.Elapsed > TimeSpan.FromMinutes(idleMinutes)) Application.ExitThread();
                    }
                    catch (Exception ex)
                    {
                        LogError(root, ex);
                    }
                };

                poll.Start();
                beat.Start();
                try
                {
                    Application.Run();
                }
                finally
                {
                    poll.Stop();
                    poll.Dispose();
                    beat.Stop();
                    beat.Dispose();
                    manager.Dispose();
                    TryDelete(heartbeat);
                }
                return 0;
            }
        }

        // One-shot mode: shows the toast in a payload file, then exits when it has closed.
        public static int RunOnce(string payloadFile)
        {
            string root = Path.GetDirectoryName(Path.GetDirectoryName(payloadFile)) ?? "";
            try
            {
                Dpi.EnableAwareness();
                Application.EnableVisualStyles();
                Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);

                string text = File.ReadAllText(payloadFile, Encoding.UTF8);
                TryDelete(payloadFile);
                Dictionary<string, object> obj = Json.Parse(text);
                if (obj == null) return 1;

                ToastData data = ToastData.FromDictionary(obj);
                ToastManager manager = new ToastManager();
                if (manager.Add(data)) PlaySound(data);

                Stopwatch safety = Stopwatch.StartNew();
                System.Windows.Forms.Timer watch = new System.Windows.Forms.Timer();
                watch.Interval = 200;
                watch.Tick += delegate
                {
                    if (manager.Count == 0 || safety.Elapsed > TimeSpan.FromMinutes(10)) Application.ExitThread();
                };
                watch.Start();
                try
                {
                    Application.Run();
                }
                finally
                {
                    watch.Stop();
                    watch.Dispose();
                    manager.Dispose();
                }
                return 0;
            }
            catch (Exception ex)
            {
                LogError(root, ex);
                return 1;
            }
        }

        // Returns true when a quit command was received. Commands and toasts are applied in file order, so a
        // dismiss only affects the toasts that were queued before it.
        private static bool DrainQueue(string root, ToastManager manager, Stopwatch activity)
        {
            string queue = Path.Combine(root, "queue");
            string[] files;
            try
            {
                files = Directory.GetFiles(queue, "*.json");
            }
            catch (Exception)
            {
                return false;
            }
            Array.Sort(files, StringComparer.Ordinal);

            List<ToastData> created = new List<ToastData>();
            bool quit = false;
            foreach (string file in files)
            {
                try
                {
                    // File times, not payload createdAt: WSL and Windows clocks can disagree.
                    if (DateTime.UtcNow - File.GetLastWriteTimeUtc(file) > TimeSpan.FromMinutes(5))
                    {
                        TryDelete(file);
                        continue;
                    }

                    string text;
                    try
                    {
                        text = File.ReadAllText(file, Encoding.UTF8);
                    }
                    catch (IOException)
                    {
                        continue; // still being written; retry on the next tick
                    }

                    try
                    {
                        File.Delete(file);
                    }
                    catch (IOException)
                    {
                        continue;
                    }
                    catch (UnauthorizedAccessException)
                    {
                        continue;
                    }

                    Dictionary<string, object> obj = Json.Parse(text);
                    if (obj == null) continue;
                    string cmd = Json.Str(obj, "cmd", "");
                    if (string.Equals(cmd, "quit", StringComparison.Ordinal))
                    {
                        quit = true;
                        break;
                    }
                    if (string.Equals(cmd, "dismiss-session", StringComparison.Ordinal))
                    {
                        manager.DismissSession(Json.Str(obj, "sessionId", ""));
                        continue;
                    }

                    ToastData data = ToastData.FromDictionary(obj);
                    if (manager.Add(data))
                    {
                        created.Add(data);
                    }
                    activity.Restart();
                }
                catch (FileNotFoundException)
                {
                    // Removed by another process between listing and reading.
                }
                catch (Exception ex)
                {
                    LogError(root, ex);
                }
            }

            PlayBestSound(created);
            return quit;
        }

        // At most one sound per batch, and only for toasts that were actually created: the most urgent kind wins.
        private static void PlayBestSound(List<ToastData> created)
        {
            ToastData best = null;
            int bestRank = -1;
            foreach (ToastData d in created)
            {
                if (!d.SoundEnabled) continue;
                int rank = SoundRank(d.Kind);
                if (rank > bestRank)
                {
                    best = d;
                    bestRank = rank;
                }
            }
            if (best != null) PlaySound(best);
        }

        private static int SoundRank(string kind)
        {
            switch (kind)
            {
                case "permission":
                    return 5;
                case "error":
                    return 4;
                case "input":
                    return 3;
                case "done":
                    return 2;
                default:
                    return 1;
            }
        }

        private static void PlaySound(ToastData d)
        {
            if (d == null || !d.SoundEnabled) return;
            try
            {
                if (!string.IsNullOrEmpty(d.SoundFile) && File.Exists(d.SoundFile))
                {
                    _player = new SoundPlayer(d.SoundFile);
                    _player.Play();
                    return;
                }
            }
            catch (Exception) { }
            try
            {
                if (d.Kind == "permission" || d.Kind == "error") SystemSounds.Exclamation.Play();
                else SystemSounds.Asterisk.Play();
            }
            catch (Exception) { }
        }

        private static void WriteHeartbeat(string path)
        {
            try
            {
                File.WriteAllText(path, DateTime.UtcNow.Ticks.ToString(CultureInfo.InvariantCulture), Encoding.ASCII);
            }
            catch (Exception) { }
        }

        private static void ReplaceStartingHeartbeat(string path)
        {
            try
            {
                if (!File.Exists(path)) return;
                string content = File.ReadAllText(path, Encoding.ASCII);
                if (content.StartsWith("starting", StringComparison.Ordinal)) WriteHeartbeat(path);
            }
            catch (Exception) { }
        }

        private static void TryDelete(string path)
        {
            try
            {
                File.Delete(path);
            }
            catch (Exception) { }
        }

        private static void LogError(string root, Exception ex)
        {
            if (string.IsNullOrEmpty(root)) return;
            try
            {
                string file = Path.Combine(root, "error.log");
                FileInfo info = new FileInfo(file);
                if (info.Exists && info.Length > ErrorLogLimitBytes) File.Delete(file);
                File.AppendAllText(file, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture) + " " + ex + Environment.NewLine, Encoding.UTF8);
            }
            catch (Exception) { }
        }
    }
}
