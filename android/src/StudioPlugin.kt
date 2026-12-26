package studio.betterendfield.bem

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

@TauriPlugin
class StudioPlugin(private val activity: Activity) : Plugin(activity) {
    private val docs = StudioDocuments(activity)
    private val folders = WorkspaceFolders(activity, docs)
    private val projectIo = Executors.newSingleThreadExecutor()
    private val io = Executors.newSingleThreadExecutor()
    private val picking = AtomicBoolean()
    private val workIntent get() = Intent(activity, StudioWorkService::class.java)

    private fun done(i: Invoke, value: Any? = null) {
        if (value == null) i.resolve() else i.resolveObject(value)
    }

    private fun guarded(i: Invoke, block: () -> Unit) {
        try { block() } catch (e: Exception) { i.reject(e.message ?: "Android 操作失败") }
    }

    private fun ui(i: Invoke, block: () -> Unit) = activity.runOnUiThread { guarded(i, block) }

    @Command
    fun perform(i: Invoke) {
        val a = i.getArgs()
        val op = a.getString("op")
        when (op) {
            "workspace" -> when (a.getString("mode")) {
                "new", "bind", "connect", "copy" -> ui(i) { picker(i,a) }
                "cancel", "progress" -> guarded(i) { done(i,folders.progress(a)) }
                else -> projectIo.execute { guarded(i) { done(i,folders.run(a)) } }
            }
            "prepare", "network", "vault", "share", "openBlend", "installBem" -> io.execute {
                guarded(i) {
                    when (op) {
                        "prepare" -> done(i, mapOf(
                            "libraries" to StudioRuntime.prepare(activity, File(a.getString("base"))),
                            "preferredAbi" to Build.SUPPORTED_64_BIT_ABIS.firstOrNull().orEmpty()
                        ))
                        "network" -> {
                            StudioRuntime.updateNetwork(activity, File(a.getString("base")))
                            done(i)
                        }
                        "vault" -> done(i, StudioVault.transform(a.getString("value"),a.getBoolean("seal")))
                        else -> {
                            val intent = docs.send(File(a.getString("path")), op)
                            ui(i) {
                                if (op=="installBem" && intent.resolveActivity(activity.packageManager)==null)
                                    error("未找到 Better Endfield 安装入口。请安装新版 BE，或将模型另存到手机。")
                                activity.startActivity(intent)
                                done(i)
                            }
                        }
                    }
                }
            }
            else -> ui(i) {
                when (op) {
                    "confirm" -> AlertDialog.Builder(activity)
                        .setTitle(a.getString("title")).setMessage(a.getString("text"))
                        .setPositiveButton("继续") { _, _ -> done(i,true) }
                        .setNegativeButton("取消") { _, _ -> done(i,false) }
                        .setOnCancelListener { done(i,false) }.show()
                    "select", "folder", "save" -> picker(i,a)
                    "external" -> {
                        val uri = Uri.parse(a.getString("url"))
                        require(uri.scheme == "https" && !uri.host.isNullOrBlank())
                        activity.startActivity(Intent(Intent.ACTION_VIEW,uri))
                        done(i)
                    }
                    "hasBlender" -> done(i, blender() != null)
                    "cache" -> done(i, activity.cacheDir.path)
                    "launchBlender" -> {
                        val intent = blender() ?: error("未找到 Android Blender。请先安装，或手动打开其他移植版")
                        activity.startActivity(intent)
                        done(i)
                    }
                    "work" -> {
                        if (a.getBoolean("active")) activity.startForegroundService(workIntent)
                        else activity.stopService(workIntent)
                        done(i)
                    }
                    "notifications" -> {
                        if (Build.VERSION.SDK_INT >= 33) {
                            activity.requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 940)
                        }
                        done(i)
                    }
                    "background" -> {
                        activity.moveTaskToBack(true)
                        done(i)
                    }
                    else -> i.reject("未知手机操作")
                }
            }
        }
    }

    private fun blender() = activity.packageManager.getLaunchIntentForPackage("org.blender.blender")

    private fun picker(i: Invoke, args: JSObject) {
        check(picking.compareAndSet(false,true)) { "已有文件选择窗口打开" }
        try {
            val intent = when (args.getString("op")) {
                "workspace" -> Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                        Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION)
                }
                "folder" -> Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
                "save" -> Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = args.optString("mime","application/octet-stream")
                    putExtra(Intent.EXTRA_TITLE,args.getString("name"))
                }
                else -> Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, args.optBoolean("multiple",false))
                }
            }
            startActivityForResult(i, intent, "picked")
        } catch (e: Exception) { picking.set(false); throw e }
    }

    @ActivityCallback
    private fun picked(i: Invoke, result: ActivityResult) {
        picking.set(false)
        val data = result.data
        if (result.resultCode != Activity.RESULT_OK || data == null) { done(i); return }
        if (i.getArgs().getString("op") == "workspace") {
            projectIo.execute { guarded(i) { done(i,folders.run(i.getArgs(),data)) } }
            return
        }
        io.execute {
            guarded(i) {
                val a = i.getArgs()
                when (a.getString("op")) {
                    "save" -> {
                        docs.save(File(a.getString("path")), requireNotNull(data.data))
                        done(i, true)
                    }
                    "folder" -> done(i, docs.tree(requireNotNull(data.data), File(a.getString("dir"))).path)
                    else -> done(i, docs.pick(data, File(a.getString("dir"))))
                }
            }
        }
    }

    override fun onDestroy(activity: androidx.appcompat.app.AppCompatActivity) {
        if (activity.isFinishing) activity.stopService(workIntent)
        projectIo.shutdown()
        io.shutdown()
    }
}
