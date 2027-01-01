// Meow SSH Bridge —— WPF 日志窗口，和 WinForms 托盘共用 UI 线程。
using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Forms.Integration;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Shell;
using System.Windows.Threading;

namespace MeowSshBridge
{
    internal sealed class LogForm : Window
    {
        private readonly TrayContext owner;
        private readonly Grid view;
        private readonly TextBox addressBox;
        private readonly TextBox tokenBox;
        private readonly TextBox portBox;
        private readonly RichTextBox logBox;
        private readonly CheckBox autoScroll;
        private int currentPort = 8765;
        private bool scrollPending;

        public bool AllowClose;
        public bool IsDisposed { get; private set; }
        public bool MinimizeInsteadOfHide { get; set; }

        public LogForm(TrayContext owner, System.Drawing.Icon icon)
        {
            this.owner = owner;
            Title = "Meow SSH Bridge";
            Icon = Imaging.CreateBitmapSourceFromHIcon(icon.Handle, Int32Rect.Empty, BitmapSizeOptions.FromEmptyOptions());
            Width = Math.Min(860, SystemParameters.WorkArea.Width);
            Height = Math.Min(640, SystemParameters.WorkArea.Height);
            MinWidth = 650;
            MinHeight = 480;
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            // 只保留自绘标题按钮，避免系统标题栏透过玻璃背景重复显示。
            WindowStyle = WindowStyle.None;
            Background = Brushes.Transparent;
            WindowChrome.SetWindowChrome(this, new WindowChrome
            {
                CaptionHeight = 66,
                ResizeBorderThickness = new Thickness(6),
                GlassFrameThickness = new Thickness(-1),
                CornerRadius = new CornerRadius(0),
                UseAeroCaptionButtons = false
            });

            // 只解析随 exe 嵌入的布局，运行日志、地址和令牌始终按纯文本显示。
            var resources = Assembly.GetExecutingAssembly();
            using (Stream stream = resources.GetManifestResourceStream("LogView.xaml"))
                view = (Grid)XamlReader.Load(stream);
            Content = view;
            ElementHost.EnableModelessKeyboardInterop(this);
            using (Stream stream = resources.GetManifestResourceStream("icon.png"))
                Part<Image>("Logo").Source = BitmapFrame.Create(stream, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
            addressBox = Part<TextBox>("Address");
            tokenBox = Part<TextBox>("Token");
            portBox = Part<TextBox>("Port");
            logBox = Part<RichTextBox>("Log");
            autoScroll = Part<CheckBox>("AutoScroll");

            Part<Button>("CopyAddress").Click += (s, e) => Copy(addressBox.Text, "地址");
            Part<Button>("CopyToken").Click += (s, e) => Copy(tokenBox.Text, "令牌");
            Part<Button>("Apply").Click += (s, e) => ApplyPortFromText();
            portBox.KeyDown += (s, e) =>
            {
                if (e.Key == Key.Enter) { e.Handled = true; ApplyPortFromText(); }
            };
            Part<Button>("Restart").Click += (s, e) => owner.RestartBridge();
            Part<Button>("Clear").Click += (s, e) => { logBox.Document.Blocks.Clear(); owner.ClearLog(); };
            autoScroll.Checked += (s, e) => FollowLog();
            IsVisibleChanged += (s, e) => FollowLog();
            Part<Button>("OpenDir").Click += (s, e) => owner.OpenDataDir();
            Part<Button>("HideWindow").Click += (s, e) => Close();
            Part<Button>("Quit").Click += (s, e) => owner.Quit();
            Part<Button>("Minimize").Click += (s, e) => SystemCommands.MinimizeWindow(this);
            Part<Button>("Maximize").Click += (s, e) =>
            {
                if (WindowState == WindowState.Maximized) SystemCommands.RestoreWindow(this);
                else SystemCommands.MaximizeWindow(this);
            };
            Part<Button>("Dismiss").Click += (s, e) => Close();

            Closing += (s, e) =>
            {
                if (AllowClose) return;
                e.Cancel = true;
                if (MinimizeInsteadOfHide) WindowState = WindowState.Minimized;
                else Hide();
            };
            Closed += (s, e) => IsDisposed = true;
            StateChanged += (s, e) =>
            {
                bool maximized = WindowState == WindowState.Maximized;
                var button = Part<Button>("Maximize");
                button.Content = maximized ? "\uE923" : "\uE922";
                button.ToolTip = maximized ? "还原" : "最大化";
            };
            SourceInitialized += (s, e) =>
            {
                ((HwndSource)PresentationSource.FromVisual(this)).AddHook(AdjustMaximizedBounds);
                SetBackdrop();
                if (MinimizeInsteadOfHide)
                {
                    Part<Button>("HideWindow").Content = "最小化";
                    Part<Button>("Dismiss").ToolTip = "最小化到任务栏";
                }
            };

            if (SystemParameters.ClientAreaAnimation && !SystemParameters.HighContrast)
            {
                var light = Part<FrameworkElement>("Light");
                var position = new TranslateTransform();
                light.RenderTransform = position;
                view.MouseMove += (s, e) =>
                {
                    Point p = e.GetPosition(view);
                    position.X = p.X - light.Width / 2;
                    position.Y = p.Y - light.Height / 2;
                    light.Visibility = Visibility.Visible;
                };
                view.MouseLeave += (s, e) => light.Visibility = Visibility.Hidden;
            }
        }

        private T Part<T>(string name) where T : FrameworkElement
        {
            return (T)view.FindName(name);
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MinMaxInfo
        {
            public System.Drawing.Point Reserved, MaxSize, MaxPosition, MinTrackSize, MaxTrackSize;
        }

        // 无系统标题栏时，最大化默认会覆盖任务栏。只调整最大化范围，保留 WPF 的缩放限制。
        private static IntPtr AdjustMaximizedBounds(IntPtr hwnd, int message, IntPtr wParam, IntPtr lParam, ref bool handled)
        {
            const int WM_GETMINMAXINFO = 0x0024;
            if (message != WM_GETMINMAXINFO) return IntPtr.Zero;
            var screen = System.Windows.Forms.Screen.FromHandle(hwnd);
            var work = screen.WorkingArea;
            var info = (MinMaxInfo)Marshal.PtrToStructure(lParam, typeof(MinMaxInfo));
            info.MaxPosition = new System.Drawing.Point(work.Left - screen.Bounds.Left, work.Top - screen.Bounds.Top);
            info.MaxSize = new System.Drawing.Point(work.Width, work.Height);
            Marshal.StructureToPtr(info, lParam, false);
            return IntPtr.Zero;
        }

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

        private void SetBackdrop()
        {
            // 默认使用不透明的渐变底。系统接受 Acrylic 后，只降低底色的不透明度。
            if (SystemParameters.HighContrast || Environment.OSVersion.Version.Build < 22621) return;
            const int ImmersiveDarkMode = 20, SystemBackdropType = 38;
            int enabled = 1, acrylic = 3;
            IntPtr hwnd = new WindowInteropHelper(this).Handle;
            DwmSetWindowAttribute(hwnd, ImmersiveDarkMode, ref enabled, sizeof(int));
            if (DwmSetWindowAttribute(hwnd, SystemBackdropType, ref acrylic, sizeof(int)) == 0)
                Part<Border>("Tint").Opacity = 0.62;
        }

        public void SetPort(int port)
        {
            currentPort = port;
            portBox.Text = port.ToString();
        }

        private void ApplyPortFromText()
        {
            int port;
            if (!int.TryParse(portBox.Text.Trim(), out port) || port < 1 || port > 65535)
            {
                Append(new LogEntry { Time = DateTime.Now, Level = "error", Text = "端口必须是 1-65535 之间的数字。" });
                portBox.Focus();
                portBox.SelectAll();
                return;
            }
            if (port == currentPort) return;
            SetPort(port);
            owner.ApplyPort(port);
        }

        public void UpdateStatus(bool running, string address, string token)
        {
            var status = Part<TextBlock>("Status");
            status.Text = running ? "运行中" : "未运行";
            status.Foreground = (Brush)view.Resources[running ? "Success" : "Error"];
            Title = "Meow SSH Bridge — 运行日志（" + status.Text + "）";
            if (!string.IsNullOrEmpty(address)) addressBox.Text = address;
            if (!string.IsNullOrEmpty(token)) tokenBox.Text = token;
        }

        public void LoadEntries(IEnumerable<LogEntry> entries)
        {
            logBox.BeginChange();
            try
            {
                logBox.Document.Blocks.Clear();
                foreach (LogEntry entry in entries) AppendLine(entry);
            }
            finally { logBox.EndChange(); }
            FollowLog();
        }

        public void Append(LogEntry entry)
        {
            if (!Dispatcher.CheckAccess())
            {
                Dispatcher.BeginInvoke(new Action(() => Append(entry)));
                return;
            }
            if (IsDisposed) return;
            AppendLine(entry);
            FollowLog();
        }

        // 日志连续到达时只排一次滚动，隐藏到托盘时不触发布局。
        private void FollowLog()
        {
            if (scrollPending || !IsVisible || autoScroll.IsChecked != true) return;
            scrollPending = true;
            Dispatcher.BeginInvoke(DispatcherPriority.Loaded, new Action(() =>
            {
                scrollPending = false;
                if (IsVisible && autoScroll.IsChecked == true) logBox.ScrollToEnd();
            }));
        }

        private void AppendLine(LogEntry entry)
        {
            Brush color = logBox.Foreground;
            switch (entry.Level)
            {
                case "success": color = (Brush)view.Resources["Success"]; break;
                case "warn": color = (Brush)view.Resources["Warning"]; break;
                case "error": color = (Brush)view.Resources["Error"]; break;
            }

            var line = new Paragraph { Margin = new Thickness(0), LineHeight = 23 };
            line.Inlines.Add(new Run(entry.Time.ToString("HH:mm:ss") + "   ") { Foreground = (Brush)view.Resources["Time"] });
            line.Inlines.Add(new Run(entry.Text) { Foreground = color });
            var lines = logBox.Document.Blocks;
            lines.Add(line);
            if (lines.Count > 2000) lines.Remove(lines.FirstBlock);
        }

        private void Copy(string text, string name)
        {
            if (string.IsNullOrEmpty(text) || text == "—") return;
            try
            {
                Clipboard.SetText(text);
                Append(new LogEntry { Time = DateTime.Now, Level = "info", Text = "已复制" + name + "到剪贴板。" });
            }
            catch (Exception ex)
            {
                Append(new LogEntry { Time = DateTime.Now, Level = "error", Text = "复制失败：" + ex.Message });
            }
        }
    }
}
