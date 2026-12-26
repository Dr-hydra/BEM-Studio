package studio.betterendfield.bem

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.CancellationSignal
import android.os.OperationCanceledException
import android.provider.DocumentsContract as Dc
import android.provider.DocumentsContract.Document
import android.webkit.MimeTypeMap
import app.tauri.plugin.JSObject
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.nio.file.Files
import java.util.concurrent.CancellationException
import java.util.concurrent.atomic.AtomicReference

/**
 * Tools require a POSIX directory. Pair each local project with at most one
 * persisted document tree. Sync is explicitly additive in either direction:
 * no updates/deletions, including when a newer version exists on either side.
 */
internal class WorkspaceFolders(context: Context, private val docs: StudioDocuments) {
    private val resolver = context.contentResolver
    private val prefs = context.getSharedPreferences("workspace-folders", Context.MODE_PRIVATE)
    private val current = AtomicReference<Job?>()

    private class Job(val id: String) {
        private val buffer by lazy(LazyThreadSafetyMode.NONE) { ByteArray(128 * 1024) }
        val signal = CancellationSignal()
        @Volatile var copied = 0
        @Volatile var skipped = 0
        @Volatile var bytes = 0L
        @Volatile var file = ""

        fun check() {
            if (signal.isCanceled) throw CancellationException("已停止，已写入的完整文件会保留")
        }

        fun transfer(input: InputStream, output: OutputStream) {
            while (true) {
                check()
                val n = input.read(buffer)
                check()
                if (n < 0) return
                output.write(buffer, 0, n)
                bytes += n
            }
        }

        fun summary() = mapOf("copied" to copied, "skipped" to skipped, "bytes" to bytes, "file" to file)
    }

    fun progress(args: JSObject): Any? {
        val active = current.get()?.takeIf { it.id == args.getString("job") } ?: return null
        if (args.getString("mode") == "cancel") active.signal.cancel()
        return active.summary()
    }

    private data class Link(val tree: Uri, val id: String, val label: String) {
        fun uri(doc: String = id): Uri = Dc.buildDocumentUriUsingTree(tree, doc)
        fun encode() = JSONObject().put("tree",tree.toString()).put("id",id).put("label",label).toString()
    }

    private fun link(name: String): Link? {
        val raw = prefs.getString(name,null) ?: return null
        val json = JSONObject(raw)
        return Link(Uri.parse(json.getString("tree")), json.getString("id"), json.getString("label"))
    }

    private fun find(parent: File, tree: Uri, id: String): File? {
        for (name in prefs.all.keys) {
            val saved = link(name) ?: continue
            if (saved.tree.authority != tree.authority || saved.id != id) continue
            val path = File(parent,name)
            if (path.isDirectory && !Files.isSymbolicLink(path.toPath())) return path
        }
        return null
    }

    private fun info(project: File, grants: List<android.content.UriPermission> = resolver.persistedUriPermissions): Map<String,Any> {
        val saved = link(project.name)
        val grant = saved?.let { l -> grants.find { it.uri == l.tree } }
        return mapOf(
            "path" to project.path, "name" to project.name,
            "phone" to saved?.label.orEmpty(), "read" to (grant?.isReadPermission == true),
            "write" to (grant?.isWritePermission == true)
        )
    }

    private fun release(tree: Uri) {
        // A parent selected to create several sibling projects can back them all.
        if (prefs.all.keys.any { link(it)?.tree == tree }) return
        val grant = resolver.persistedUriPermissions.find { it.uri == tree } ?: return
        var flags = 0
        if (grant.isReadPermission) flags = flags or Intent.FLAG_GRANT_READ_URI_PERMISSION
        if (grant.isWritePermission) flags = flags or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        if (flags != 0) runCatching { resolver.releasePersistableUriPermission(tree,flags) }
    }

    // Include removed or missing database entries, not just files on disk.
    private fun available(parent: File, raw: String, registered: Set<String>): File {
        val name = docs.clean(raw.ifBlank { "BEM 工作区" }).let {
            if (it.startsWith(".incoming-")) "工程-${it.removePrefix(".incoming-")}" else it
        }
        // SQLite NOCASE folds ASCII only. Do not merge distinct non-ASCII names.
        fun key(raw: String) = buildString(raw.length) {
            for (c in raw) append(if (c in 'A'..'Z') c.lowercaseChar() else c)
        }
        val occupied = (registered + parent.list().orEmpty() + prefs.all.keys).mapTo(mutableSetOf(),::key)
        var label = name
        var number = 2
        while (key(label) in occupied) label = "$name (${number++})"
        return File(parent,label)
    }

    private fun create(parent: File, name: String, registered: Set<String>) =
        available(parent,name,registered).also { check(it.mkdir()) { "无法新建工作区" } }

    private fun pair(parent: File, project: File?, selected: Intent, newName: String?, registered: Set<String>): File {
        val tree = requireNotNull(selected.data)
        require(tree.scheme=="content" && Dc.isTreeUri(tree)) { "请选择一个可访问的目录" }
        var id = Dc.getTreeDocumentId(tree)
        val existing = if (newName == null) find(parent,tree,id) else null
        check(existing == null || project == null || existing.canonicalFile == project.canonicalFile) {
            "此目录已关联「${existing?.name}」，请直接打开该工作区"
        }
        val read = Intent.FLAG_GRANT_READ_URI_PERMISSION
        val write = Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        val flags = selected.flags and (read or write)
        check((flags and read) != 0) { "未取得目录读取权限，可改用导入副本" }
        try {
            resolver.takePersistableUriPermission(tree, flags)
        } catch (_: SecurityException) {
            error("该文件管理器无法保留授权。请使用系统文件选择器，或导入副本。")
        }
        try {
            var uri = Dc.buildDocumentUriUsingTree(tree,id)
            if (newName != null) {
                check((flags and write) != 0) { "此位置只读，请选择可以新建文件夹的位置" }
                val label = docs.clean(newName.ifBlank { "BEM 工作区" })
                check(children(tree,id).none { it.name.equals(label,true) }) {
                    "这里已存在「$label」。请换个名称，或打开已有目录。"
                }
                uri = Dc.createDocument(resolver,uri,Document.MIME_TYPE_DIR,label)
                    ?: error("无法在所选位置创建工作区")
                id = Dc.getDocumentId(uri)
            }
            val label = docs.display(uri) ?: id.substringAfterLast('/').ifBlank { "手机工作区" }
            val phone = if (tree.authority=="com.android.externalstorage.documents") {
                val volume=id.substringBefore(':').let { if (it=="primary") "内部存储" else it }
                "$volume/${id.substringAfter(':',label)}"
            } else "${tree.authority} / $label"
            val local = existing ?: project ?: create(parent,label,registered)
            val old = link(local.name)
            check(prefs.edit().putString(local.name,Link(tree,id,phone).encode()).commit()) {
                "无法保存目录关联"
            }
            if (old != null && old.tree != tree) release(old.tree)
            return local
        } finally {
            release(tree)
        }
    }

    fun run(args: JSObject, selected: Intent? = null): Any {
        val mode = args.getString("mode")
        val parent = File(args.getString("dir"))
        val names = args.optJSONArray("reserved")
        val registered = mutableSetOf<String>()
        if (names!=null) for (i in 0 until names.length()) registered += names.getString(i)
        val local = args.optString("project","").takeIf { it.isNotEmpty() }?.let { File(it) }
        val job = Job(args.optString("job",""))
        check(current.compareAndSet(null,job)) { "请等当前目录操作结束" }
        try {
            when (mode) {
                "library", "unregistered" -> {
                    val grants = resolver.persistedUriPermissions
                    return parent.listFiles().orEmpty()
                        .filter { it.isDirectory && !it.name.startsWith(".incoming-") && !Files.isSymbolicLink(it.toPath()) }
                        .filter { mode == "library" || it.name !in registered }
                        .sortedByDescending { it.lastModified() }.map { info(it, grants) }
                }
                "private" -> return info(create(parent,args.getString("name"),registered))
                "new" -> return info(pair(parent,null,requireNotNull(selected),args.getString("name"),registered))
                "bind" -> return info(pair(parent,requireNotNull(local),requireNotNull(selected),null,registered))
                "deduplicate" -> {
                    // Only dispatched after explicit confirmation for an unregistered old folder.
                    val src = requireNotNull(local)
                    check(src.parentFile==parent && src.name !in registered && !Files.isSymbolicLink(src.toPath()))
                    val dst = available(parent,src.name,registered)
                    val old = link(src.name)
                    Files.move(src.toPath(),dst.toPath())
                    if (old!=null && !prefs.edit().remove(src.name).putString(dst.name,old.encode()).commit()) {
                        Files.move(dst.toPath(),src.toPath())
                        prefs.edit().remove(dst.name).putString(src.name,old.encode()).commit()
                        error("未能保存关联，已恢复原目录")
                    }
                    return info(dst)
                }
                "location" -> return info(requireNotNull(local))
                "unlink" -> {
                    val project = requireNotNull(local)
                    val old = link(project.name)
                    check(prefs.edit().remove(project.name).commit()) { "未能解除目录关联" }
                    if (old != null) release(old.tree)
                    return info(project)
                }
            }
            val independent = mode=="copy"
            val selectedUri = if (independent) requireNotNull(selected?.data) else null
            val project = when {
                selectedUri!=null -> create(parent,docs.display(Dc.buildDocumentUriUsingTree(selectedUri,Dc.getTreeDocumentId(selectedUri)))?:"导入工程",registered)
                mode=="connect" -> pair(parent,null,requireNotNull(selected),null,registered)
                else -> requireNotNull(local)
            }
            val location = info(project)
            if (mode=="connect" && !args.optBoolean("importFiles",false)) return location
            val remote = if(selectedUri!=null) Link(selectedUri,Dc.getTreeDocumentId(selectedUri),"")
                else link(project.name) ?: error("请先关联手机目录")
            val push = mode=="push"
            check(push || mode=="pull" || mode=="connect" || independent)
            check(independent || location[if (push) "write" else "read"] == true) { "请重新选择手机目录并授权" }
            val warning = try {
                sync(project,remote,push,job)
                ""
            } catch (e: Exception) {
                when {
                    job.signal.isCanceled || e is OperationCanceledException -> "已停止，已写入的完整文件会保留"
                    e is SecurityException -> "目录授权已失效，请重新关联"
                    else -> "传输中断，处理到 ${job.file.ifBlank { project.name }}。${e.message.orEmpty()}"
                }
            }
            return location + job.summary() + mapOf("warning" to warning.orEmpty())
        } finally {
            current.compareAndSet(job,null)
        }
    }

    private data class DocumentEntry(val id: String, val name: String, val directory: Boolean)

    private fun children(tree: Uri, id: String, job: Job? = null): List<DocumentEntry> {
        val uri = Dc.buildChildDocumentsUriUsingTree(tree,id)
        val columns = arrayOf(Document.COLUMN_DOCUMENT_ID,Document.COLUMN_DISPLAY_NAME,Document.COLUMN_MIME_TYPE)
        val cursor = resolver.query(uri,columns,null,null,null,job?.signal) ?: error("无法读取手机目录")
        return cursor.use {
            val result = mutableListOf<DocumentEntry>()
            while (it.moveToNext()) {
                job?.check()
                result += DocumentEntry(it.getString(0), it.getString(1) ?: continue, it.getString(2)==Document.MIME_TYPE_DIR)
            }
            check(!it.extras.getBoolean(Dc.EXTRA_LOADING,false)) { "目录正在加载，请稍后重试" }
            result
        }
    }

    private fun transferable(name: String) = name !in setOf(".", "..", ".git", ".bemstudio", ".nomedia") &&
        name.isNotBlank() && !name.startsWith(".incoming-") && '/' !in name && '\u0000' !in name

    private fun sync(root: File, link: Link, push: Boolean, job: Job) {
        val canonicalRoot = root.canonicalFile.toPath()
        val stack = ArrayDeque<Pair<File,String>>()
        stack.add(root to link.id)
        val seen = mutableSetOf<String>()
        while (stack.isNotEmpty()) {
            job.check()
            val (dir,id) = stack.removeLast()
            if (!seen.add(id)) continue
            check(!Files.isSymbolicLink(dir.toPath()) && dir.canonicalFile.toPath().startsWith(canonicalRoot)) {
                "文件夹已移到工作区外"
            }
            val remote = children(link.tree,id,job)
            if (push) {
                val existing = remote.associateBy { it.name.lowercase() }
                val known = remote.mapTo(mutableSetOf()) { it.id }
                val names = mutableSetOf<String>()
                for (src in dir.listFiles() ?: error("无法读取本地目录")) {
                    job.check()
                    if (!transferable(src.name) || Files.isSymbolicLink(src.toPath())) continue
                    val key = src.name.lowercase()
                    val old = existing[key]
                    job.file = src.name
                    if (!names.add(key)) { job.skipped++; continue }
                    if (old!=null) {
                        if (src.isDirectory && old.directory) stack.add(src to old.id)
                        else job.skipped++
                        continue
                    }
                    if (!src.isDirectory && !src.isFile) continue
                    val mime = if (src.isDirectory) Document.MIME_TYPE_DIR else
                        MimeTypeMap.getSingleton().getMimeTypeFromExtension(src.extension.lowercase()) ?: "application/octet-stream"
                    val dest = Dc.createDocument(resolver,link.uri(id),mime,src.name) ?: error("无法新建文件")
                    val childId = Dc.getDocumentId(dest)
                    if (!known.add(childId)) { job.skipped++; continue }
                    if (src.isDirectory) stack.add(src to childId)
                    else {
                        // Roll back only the new, partial output, never a pre-existing document.
                        try {
                            check(src.canonicalFile.toPath().startsWith(canonicalRoot)) { "文件已移到工作区外" }
                            src.inputStream().use { input ->
                                val target=resolver.openAssetFileDescriptor(dest,"w",job.signal) ?: error("无法写入手机目录")
                                target.use { it.createOutputStream().use { output -> job.transfer(input,output) } }
                            }
                            job.copied++
                        } catch (e: Exception) {
                            runCatching { Dc.deleteDocument(resolver,dest) }
                            throw e
                        }
                    }
                }
            } else {
                for (entry in remote) {
                    job.check()
                    if (!transferable(entry.name)) continue
                    val dst = File(dir,entry.name)
                    job.file = entry.name
                    if (Files.isSymbolicLink(dst.toPath())) { job.skipped++; continue }
                    if (entry.directory) {
                        if (dst.isDirectory || dst.mkdir()) stack.add(dst to entry.id)
                        else job.skipped++
                    } else if (dst.exists()) job.skipped++
                    else {
                        val tmp=File.createTempFile(".incoming-", ".part", dir)
                        try {
                            val input = resolver.openAssetFileDescriptor(link.uri(entry.id),"r",job.signal) ?: error("无法读取手机文件")
                            input.use { it.createInputStream().use { source -> tmp.outputStream().use { job.transfer(source,it) } } }
                            job.check()
                            Files.move(tmp.toPath(),dst.toPath())
                            job.copied++
                        } finally { tmp.delete() }
                    }
                }
            }
        }
    }
}
