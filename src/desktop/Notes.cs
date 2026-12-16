using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("笔记")]
[assembly: AssemblyProduct("notes-app")]
[assembly: AssemblyVersion("1.1.1.0")]
[assembly: AssemblyFileVersion("1.1.1.0")]
[assembly: AssemblyInformationalVersion("1.1.1")]

namespace LocalNotes {
    static class Program {
        internal static readonly string Bin = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
        // The portable ZIP puts the only launch entry next to src/ and scripts/.
        // A source build keeps its binaries under runtime/desktop for compatibility.
        internal static readonly string Root = File.Exists(Path.Combine(Bin, "src", "server.mjs"))
            ? Bin : Path.GetFullPath(Path.Combine(Bin, "..", ".."));
        internal static readonly string Lib = Path.Combine(Bin, "desktop-runtime");
        [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

        [STAThread]
        static void Main(string[] args) {
            bool checkOnly = args.Length == 1 && args[0] == "--check-webview";
            SetProcessDPIAware();
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            try {
                if ((Bin != Root && !String.Equals(Bin, Path.Combine(Root, "runtime", "desktop"), StringComparison.OrdinalIgnoreCase)) ||
                    !File.Exists(Path.Combine(Root, "scripts", "launch.ps1")) || !File.Exists(Path.Combine(Root, "src", "server.mjs")))
                    throw new InvalidOperationException("请完整解压应用目录后双击笔记.exe。需要桌面入口时，请创建快捷方式，不要单独移动 EXE。");
                Directory.SetCurrentDirectory(Root);
                AppDomain.CurrentDomain.AssemblyResolve += Resolve;
                if (checkOnly) { CheckWebView(); return; }
                string name;
                using (var sha = SHA256.Create()) {
                    name = @"Local\LearningNotes-" + BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(Root.ToUpperInvariant())));
                }
                bool first;
                using (var wake = new EventWaitHandle(false, EventResetMode.AutoReset, name, out first)) {
                    if (!first) { wake.Set(); return; }
                    Run(wake);
                }
            } catch (Exception ex) {
                Environment.ExitCode = 1;
                if (checkOnly) { Console.Error.WriteLine(ex); return; }
                MessageBox.Show("无法启动桌面版。请检查 desktop-runtime 文件夹和 Microsoft Edge WebView2 运行时。\n\n" + ex.GetBaseException().Message,
                    "笔记", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        // Resolve only the two managed SDK resources compiled from the pinned
        // NuGet archive. No external managed DLL or remote code base is probed.
        static readonly object SdkLock = new object();
        static Assembly coreAssembly, formsAssembly;
        static Assembly Resolve(object sender, ResolveEventArgs e) {
            string name = new AssemblyName(e.Name).Name;
            lock (SdkLock) {
                if (name == "Microsoft.Web.WebView2.Core") return coreAssembly ?? (coreAssembly = Embedded(name));
                if (name == "Microsoft.Web.WebView2.WinForms") return formsAssembly ?? (formsAssembly = Embedded(name));
                return null;
            }
        }

        static Assembly Embedded(string name) {
            using (var resource = typeof(Program).Assembly.GetManifestResourceStream(name + ".dll")) {
                if (resource == null) throw new FileNotFoundException("缺少内置组件：" + name);
                using (var bytes = new MemoryStream()) {
                    resource.CopyTo(bytes);
                    return Assembly.Load(bytes.ToArray());
                }
            }
        }

        // Exercise the actual installation path without starting the notebook
        // service or opening a user's library. Exit code zero means WebView2 is ready.
        [MethodImpl(MethodImplOptions.NoInlining)]
        static void CheckWebView() {
            Environment.ExitCode = 2;
            CoreWebView2Environment.SetLoaderDllFolderPath(Lib);
            string workspace = LocalDirectory(Root, "_workspace");
            string tasks = LocalDirectory(workspace, "tasks");
            string profile = LocalDirectory(tasks, "webview-check-" + Guid.NewGuid().ToString("N"));
            using (var form = new Form { ShowInTaskbar = false, Opacity = 0, Text = "笔记 · 组件检查" })
            using (var web = new WebView2 { Dock = DockStyle.Fill }) {
                form.Controls.Add(web);
                form.Shown += async delegate {
                    try {
                        var env = await CoreWebView2Environment.CreateAsync(null, profile);
                        await web.EnsureCoreWebView2Async(env);
                        if (web.CoreWebView2 != null) Environment.ExitCode = 0;
                    } catch (Exception ex) { Console.Error.WriteLine(ex); Environment.ExitCode = 3; }
                    finally { form.Close(); }
                };
                Application.Run(form);
            }
        }

        // Load the optional Windows assemblies only after the resolver is installed.
        [MethodImpl(MethodImplOptions.NoInlining)]
        static void Run(EventWaitHandle wake) {
            CoreWebView2Environment.SetLoaderDllFolderPath(Lib);
            using (var window = new NotebookWindow(wake)) Application.Run(window);
        }

        internal static string LocalDirectory(string parent, string leaf) {
            string dir = Path.Combine(parent, leaf);
            if ((Directory.CreateDirectory(dir).Attributes & FileAttributes.ReparsePoint) != 0)
                throw new IOException("运行目录不能是符号链接或目录联接。" + dir);
            return dir;
        }

        // The existing launcher owns process identity checks, port reuse and the shared start lock.
        internal static async Task<Uri> StartLocalService() {
            int port;
            if (!int.TryParse(Environment.GetEnvironmentVariable("NOTES_DESKTOP_PORT"), out port) || port < 1 || port > 65535) port = 4317;
            string powershell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
            var info = new ProcessStartInfo(powershell, "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"" +
                Path.Combine(Root, "scripts", "launch.ps1") + "\" -NoOpen -DesktopPid " + Process.GetCurrentProcess().Id + " -Port " + port) {
                WorkingDirectory = Root, UseShellExecute = false, CreateNoWindow = true
            };
            info.EnvironmentVariables.Remove("NOTES_WORKSPACE_ROOT");
            using (var process = Process.Start(info)) {
                bool exited = await Task.Run(() => process.WaitForExit(35000));
                if (!exited) throw new TimeoutException("本机服务启动超时，请检查运行记录。");
                port = process.ExitCode - 100000;
                if (port > 0 && port <= 65535) return new Uri("http://127.0.0.1:" + port + "/");
                throw new InvalidOperationException("无法启动本机笔记服务。请检查 Node.js 版本、端口及 runtime 中的启动日志。");
            }
        }
    }

    sealed class NotebookWindow : Form {
        readonly WebView2 browser = new WebView2();
        readonly Label splash = new Label();
        readonly System.Windows.Forms.Timer activation = new System.Windows.Forms.Timer { Interval = 250 };
        Uri home;
        bool ready, closing, approved;
        long sequence;
        TaskCompletionSource<string> reply;

        public NotebookWindow(EventWaitHandle wake) {
            Text = "笔记 · 正在启动";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            StartPosition = FormStartPosition.CenterScreen;
            var area = Screen.FromPoint(Cursor.Position).WorkingArea;
            Size = new Size(Math.Min(1480, (int)(area.Width * .9)), Math.Min(960, (int)(area.Height * .9)));
            MinimumSize = new Size(620, 480);
            BackColor = Color.FromArgb(245, 245, 244);
            splash.Dock = DockStyle.Fill;
            splash.Text = "正在打开本地笔记…";
            splash.ForeColor = Color.FromArgb(52, 58, 64);
            splash.Font = new Font("Microsoft YaHei UI", 13);
            splash.TextAlign = ContentAlignment.MiddleCenter;
            browser.Dock = DockStyle.Fill;
            browser.DefaultBackgroundColor = BackColor;
            Controls.Add(browser);
            Controls.Add(splash);
            splash.BringToFront();
            activation.Tick += delegate {
                if (!wake.WaitOne(0)) return;
                if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
                Show(); Activate(); BringToFront();
            };
            activation.Start();
            Shown += Open;
            FormClosing += ClosingWindow;
            FormClosed += delegate { activation.Dispose(); };
        }

        bool IsHome(string address) {
            Uri u;
            return Uri.TryCreate(address, UriKind.Absolute, out u) && u.Scheme == home.Scheme && u.Host == home.Host && u.Port == home.Port
                && u.UserInfo.Length == 0 && (u.AbsolutePath == "/" || u.AbsolutePath == "/index.html");
        }

        async void Open(object sender, EventArgs args) {
            try {
                string runtime = Program.LocalDirectory(Program.Root, "runtime");
                string profile = Program.LocalDirectory(runtime, "webview2");
                var env = await CoreWebView2Environment.CreateAsync(null, profile);
                if (IsDisposed) return;
                await browser.EnsureCoreWebView2Async(env);
                if (IsDisposed) return;
                home = await Program.StartLocalService();
                if (IsDisposed) return;
                var core = browser.CoreWebView2;
                core.Settings.UserAgent += " LocalNotesDesktop/1";
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.AreBrowserAcceleratorKeysEnabled = false;
                core.Settings.IsPasswordAutosaveEnabled = false;
                core.Settings.IsGeneralAutofillEnabled = false;
                core.Settings.AreHostObjectsAllowed = false;
                core.Settings.IsWebMessageEnabled = true;
                core.NavigationStarting += (s, e) => { if (!IsHome(e.Uri) || closing) e.Cancel = true; };
                core.NewWindowRequested += (s, e) => {
                    e.Handled = true;
                    Uri url;
                    if (!e.IsUserInitiated || !Uri.TryCreate(e.Uri, UriKind.Absolute, out url) ||
                        (url.Scheme != Uri.UriSchemeHttps && url.Scheme != Uri.UriSchemeHttp)) return;
                    try { Process.Start(new ProcessStartInfo(url.AbsoluteUri) { UseShellExecute = true }); }
                    catch { MessageBox.Show(this, "系统浏览器未能打开这条链接。", "笔记"); }
                };
                core.NavigationCompleted += (s, e) => {
                    if (!e.IsSuccess && !ready) { splash.Text = "本地页面未能打开，请关闭窗口并重新启动。"; return; }
                    splash.Hide(); browser.Focus();
                };
                core.WebMessageReceived += Message;
                core.Navigate(home.AbsoluteUri);
            } catch (Exception ex) {
                if (IsDisposed) return;
                string reason = ex is WebView2RuntimeNotFoundException ? "请安装 Microsoft Edge WebView2 Evergreen 运行时后重新打开笔记。" : ex.GetBaseException().Message;
                MessageBox.Show(this, reason, "笔记 · 启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
                approved = true; Close();
            }
        }

        void Message(object sender, CoreWebView2WebMessageReceivedEventArgs e) {
            if (!IsHome(e.Source)) return;
            string value;
            try { value = e.TryGetWebMessageAsString(); } catch (ArgumentException) { return; }
            if (value == "notes:ready") { ready = true; Text = "笔记"; return; }
            if (reply == null || value == null) return;
            string prefix = "notes:blocked:" + sequence + ":";
            if (value == "notes:ok:" + sequence) reply.TrySetResult("");
            else if (value.StartsWith(prefix, StringComparison.Ordinal)) reply.TrySetResult(value.Substring(prefix.Length));
        }

        async void ClosingWindow(object sender, FormClosingEventArgs e) {
            if (approved || !ready) return;
            e.Cancel = true;
            if (closing) return;
            closing = true;
            browser.Enabled = false;
            Text = "笔记 · 正在确认保存";
            string reason = "无法确认保存状态，请先检查本机服务。";
            try {
                reply = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
                browser.CoreWebView2.PostWebMessageAsString("notes:close:" + (++sequence));
                if (await Task.WhenAny(reply.Task, Task.Delay(8000)) == reply.Task) reason = await reply.Task;
            } catch (Exception) { /* fail closed, never report a successful save */ }
            reply = null;
            if (IsDisposed) return;
            if (reason == "") { approved = true; Close(); return; }
            browser.Enabled = true;
            Text = "笔记";
            MessageBox.Show(this, reason, "笔记 · 窗口已保留", MessageBoxButtons.OK, MessageBoxIcon.Information);
            browser.Focus(); closing = false;
        }
    }
}
