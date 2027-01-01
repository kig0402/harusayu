package com.harusayu.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var rootView: FrameLayout
    private val appUrl = "https://kig0402.github.io/harusayu/"
    private val statusBlue = Color.parseColor("#2AA8F2")
    private val navWhite = Color.parseColor("#FFFFFF")

    // 매월 1일 자동 백업: Download/Harusayu/harusayu-latest-backup.json 1벌 덮어쓰기
    private val backupSubDir = "Harusayu"

    private data class PendingBackup(
        val tempFile: File,
        val fileName: String,
        val mimeType: String
    )

    private val pendingBackups = ConcurrentHashMap<String, PendingBackup>()

    private fun isSystemNightMode(): Boolean {
        val uiMode = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        return uiMode == Configuration.UI_MODE_NIGHT_YES
    }

    private fun applySystemBars(theme: String) {
        val statusColor = when (theme) {
            "dark" -> Color.parseColor("#15202B")
            "sepia" -> Color.parseColor("#7A5C38")
            else -> statusBlue
        }
        val navColor = when (theme) {
            "dark" -> Color.parseColor("#19212B")
            "sepia" -> Color.parseColor("#FDFBF7")
            else -> navWhite
        }
        @Suppress("DEPRECATION")
        window.statusBarColor = statusColor
        @Suppress("DEPRECATION")
        window.navigationBarColor = navColor
        if (::rootView.isInitialized) rootView.setBackgroundColor(statusColor)

        val insetsController = WindowInsetsControllerCompat(window, window.decorView)
        insetsController.isAppearanceLightStatusBars = false
        insetsController.isAppearanceLightNavigationBars = (theme != "dark")
    }

    private var fileUploadCallback: ValueCallback<Array<Uri>>? = null
    private val filePickerLauncher = registerForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        val cb = fileUploadCallback
        fileUploadCallback = null
        if (uri != null) cb?.onReceiveValue(arrayOf(uri)) else cb?.onReceiveValue(null)
    }

    private val notifPermissionLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { _ -> }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        WindowCompat.setDecorFitsSystemWindows(window, false)
        val initialTheme = if (isSystemNightMode()) "dark" else "light"
        applySystemBars(initialTheme)

        val root = FrameLayout(this).apply {
            setBackgroundColor(if (initialTheme == "dark") Color.parseColor("#15202B") else statusBlue)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        rootView = root

        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.parseColor("#F4F6F9"))
            overScrollMode = WebView.OVER_SCROLL_NEVER

            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                cacheMode = WebSettings.LOAD_DEFAULT
                useWideViewPort = true
                loadWithOverviewMode = true
                builtInZoomControls = false
                displayZoomControls = false
                setSupportZoom(false)
            }

            CookieManager.getInstance().setAcceptCookie(true)
            CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)

            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(
                    webView: WebView?,
                    filePathCallback: ValueCallback<Array<Uri>>?,
                    fileChooserParams: FileChooserParams?
                ): Boolean {
                    fileUploadCallback?.onReceiveValue(null)
                    fileUploadCallback = filePathCallback
                    // 다운로드 폴더의 .json 이 MIME 미인식으로 숨겨지지 않도록 전체 파일 허용
                    filePickerLauncher.launch("*/*")
                    return true
                }
            }

            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                    view: WebView?,
                    request: WebResourceRequest?
                ): Boolean {
                    val uri = request?.url ?: return false
                    if (uri.host == "kig0402.github.io" || uri.host?.endsWith("firebaseapp.com") == true) {
                        return false
                    }
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, uri))
                    } catch (_: Exception) {
                    }
                    return true
                }
            }
        }

        root.addView(webView)
        setContentView(root)

        // 웹 → 안드로이드 브릿지: JSON 백업을 '내 파일 > Download' 폴더에 저장
        webView.addJavascriptInterface(DownloadBridge(), "HaruSayuAndroid")

        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val sysBars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
            v.setPadding(sysBars.left, sysBars.top, sysBars.right, sysBars.bottom)
            insets
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val closeModalJs = """
                    (function() {
                      var modals = ['deleteConfirmModal', 'adviceModal', 'searchModal', 'entryModal', 'customQModal', 'fbAccountModal'];
                      for (var i = 0; i < modals.length; i++) {
                        var el = document.getElementById(modals[i]);
                        if (el && !el.classList.contains('hidden')) {
                          el.classList.add('hidden');
                          return 'closed';
                        }
                      }
                      return 'none';
                    })();
                """.trimIndent()
                webView.evaluateJavascript(closeModalJs) { result ->
                    if (result != "\"closed\"") {
                        if (webView.canGoBack()) {
                            webView.goBack()
                        } else {
                            finish()
                        }
                    }
                }
            }
        })

        webView.loadUrl(appUrl)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (::webView.isInitialized) {
            webView.evaluateJavascript("window.onNativeThemeChanged && window.onNativeThemeChanged()", null)
        }
    }

    inner class DownloadBridge {
        @JavascriptInterface
        fun isSystemDark(): Boolean {
            return isSystemNightMode()
        }

        @JavascriptInterface
        fun setTheme(effectiveTheme: String) {
            runOnUiThread {
                applySystemBars(effectiveTheme)
            }
        }

        @JavascriptInterface
        fun syncReminders(jsonStr: String) {
            runOnUiThread {
                ReminderScheduler.ensureChannel(this@MainActivity)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                    jsonStr.trim() != "[]" &&
                    ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                ) {
                    notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                }
                ReminderScheduler.saveAndScheduleAll(this@MainActivity, jsonStr)
            }
        }

        @JavascriptInterface
        fun saveToDownloads(fileName: String, content: String): String {
            return try {
                val safeName = fileName.replace(Regex("[\\\\/:*?\"<>|]"), "_")
                val bytes = content.toByteArray(Charsets.UTF_8)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val values = ContentValues().apply {
                        put(MediaStore.MediaColumns.DISPLAY_NAME, safeName)
                        put(MediaStore.MediaColumns.MIME_TYPE, "application/json")
                        put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                    }
                    val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                        ?: return "파일을 만들 수 없어요"
                    contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
                        ?: return "파일에 쓸 수 없어요"
                } else {
                    @Suppress("DEPRECATION")
                    val dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                    dir.mkdirs()
                    java.io.File(dir, safeName).writeBytes(bytes)
                }
                "ok"
            } catch (e: Exception) {
                e.message ?: "알 수 없는 오류"
            }
        }

        /* ============================================================
           매월 1일 자동 백업: Download/Harusayu/ 1벌 덮어쓰기
           · startBackupOverwrite → appendBackupChunk* → finishBackupOverwrite
           · 완료 시 웹 콜백: window.__haruSayuOnAutoBackupResult(ok, info)
           ============================================================ */
        @JavascriptInterface
        fun startBackupOverwrite(fileName: String, mimeType: String): String {
            return try {
                val safeName = sanitizeBackupFileName(fileName, "harusayu-latest-backup.json")
                val safeMime = mimeType.trim().ifBlank { "application/json" }
                val token = "bk_" + UUID.randomUUID().toString().replace("-", "")
                val tempFile = File(applicationContext.cacheDir, "$token.tmp")
                if (tempFile.exists()) tempFile.delete()
                tempFile.createNewFile()
                pendingBackups[token] = PendingBackup(tempFile, safeName, safeMime)
                token
            } catch (_: Exception) {
                ""
            }
        }

        @JavascriptInterface
        fun appendBackupChunk(token: String, base64Chunk: String): Boolean {
            val item = pendingBackups[token] ?: return false
            return try {
                val bytes = Base64.decode(base64Chunk, Base64.DEFAULT)
                FileOutputStream(item.tempFile, true).use { it.write(bytes) }
                true
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun abortBackupOverwrite(token: String) {
            val item = pendingBackups.remove(token) ?: return
            try {
                if (item.tempFile.exists()) item.tempFile.delete()
            } catch (_: Exception) {
            }
        }

        /** 임시 파일을 Download/Harusayu/<fileName> 에 기존 사본을 지우고 새로 써서 항상 1벌만 남긴다 */
        @JavascriptInterface
        fun finishBackupOverwrite(token: String): Boolean {
            val item = pendingBackups.remove(token) ?: return false
            val ok = try {
                saveFileToHarusayuOverwrite(item.fileName, item.mimeType, item.tempFile)
            } catch (_: Exception) {
                false
            } finally {
                try {
                    if (item.tempFile.exists()) item.tempFile.delete()
                } catch (_: Exception) {
                }
            }
            sendAutoBackupResult(ok, if (ok) "Download/$backupSubDir/${item.fileName}" else "save-failed")
            return ok
        }
    }

    /* ---------- 매월 1일 자동 백업 도우미 ---------- */

    private fun sanitizeBackupFileName(fileName: String, fallback: String): String {
        val cleaned = fileName.trim().replace(Regex("[\\\\/:*?\"<>|]"), "_")
        return cleaned.ifBlank { fallback }
    }

    /**
     * Download/Harusayu/<fileName> 덮어쓰기 저장.
     * - Android 10+ (API 29+): MediaStore.Downloads 에서 같은 RELATIVE_PATH·DISPLAY_NAME 항목을 먼저 삭제한 뒤
     *   IS_PENDING 으로 새로 만들어 쓴다 → OS 가 "(1)" 사본을 만들지 않고 항상 최신 1벌만 남는다.
     * - Android 9 이하: 공용 Downloads/Harusayu 직접 덮어쓰기(권한 없으면 앱 전용 폴더로 폴백).
     */
    private fun saveFileToHarusayuOverwrite(fileName: String, mimeType: String, source: File): Boolean {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val relPath = Environment.DIRECTORY_DOWNLOADS + "/" + backupSubDir + "/"
                try {
                    val sel = MediaStore.Downloads.RELATIVE_PATH + " = ? AND " + MediaStore.Downloads.DISPLAY_NAME + " = ?"
                    contentResolver.delete(MediaStore.Downloads.EXTERNAL_CONTENT_URI, sel, arrayOf(relPath, fileName))
                } catch (_: Exception) {
                }
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, fileName)
                    put(MediaStore.Downloads.MIME_TYPE, mimeType)
                    put(MediaStore.Downloads.RELATIVE_PATH, relPath)
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return false
                val ok = try {
                    contentResolver.openOutputStream(uri)?.use { out ->
                        FileInputStream(source).use { input -> input.copyTo(out, 64 * 1024) }
                        true
                    } ?: false
                } catch (_: Exception) {
                    false
                }
                if (ok) {
                    val done = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
                    contentResolver.update(uri, done, null, null)
                } else {
                    try {
                        contentResolver.delete(uri, null, null)
                    } catch (_: Exception) {
                    }
                }
                ok
            } else {
                val granted = ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.WRITE_EXTERNAL_STORAGE
                ) == PackageManager.PERMISSION_GRANTED
                @Suppress("DEPRECATION")
                val baseDir = if (granted) Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                else (getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: cacheDir)
                val dir = File(baseDir, backupSubDir)
                if (!dir.exists()) dir.mkdirs()
                val dest = File(dir, fileName)
                FileInputStream(source).use { input ->
                    FileOutputStream(dest).use { out -> input.copyTo(out, 64 * 1024) }
                }
                true
            }
        } catch (_: Exception) {
            false
        }
    }

    private fun sendAutoBackupResult(ok: Boolean, info: String) {
        try {
            if (!::webView.isInitialized) return
            val js = "window.__haruSayuOnAutoBackupResult && window.__haruSayuOnAutoBackupResult(" +
                (if (ok) "true" else "false") + "," + org.json.JSONObject.quote(info) + ")"
            runOnUiThread {
                try {
                    webView.evaluateJavascript(js, null)
                } catch (_: Exception) {
                }
            }
        } catch (_: Exception) {
        }
    }
}
