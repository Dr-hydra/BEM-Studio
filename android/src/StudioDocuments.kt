package studio.betterendfield.bem

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.provider.OpenableColumns
import androidx.core.content.FileProvider
import java.io.File
import java.io.OutputStream
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** SAF operations copy selected data once, without retaining phone-wide permissions. */
internal class StudioDocuments(private val activity: Activity) {
    private val resolver = activity.contentResolver

    fun clean(raw: String?): String {
        val part = raw.orEmpty().replace(Regex("""[\\/:*?"<>|\p{Cntrl}]"""), "_").trim().trimEnd('.')
        return part.ifBlank { "素材" }
    }

    fun display(uri: Uri): String? = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME),
        null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }

    private fun free(parent: File, name: String): File {
        val base = clean(name)
        val f = File(parent, base)
        if (!f.exists() && !java.nio.file.Files.isSymbolicLink(f.toPath())) return f
        val ext = f.extension.let { if (it.isBlank()) "" else ".$it" }
        return File(parent, "${f.nameWithoutExtension}-${UUID.randomUUID().toString().take(6)}$ext")
    }

    private fun copy(uri: Uri, folder: File, name: String?): File {
        require(uri.scheme == "content")
        val dst = free(folder, name ?: "素材")
        val temp = File.createTempFile(".incoming-", ".part", folder)
        try {
            val input = resolver.openInputStream(uri) ?: error("所选文件不可读取")
            input.use { source -> temp.outputStream().use { source.copyTo(it, 128 * 1024) } }
            java.nio.file.Files.move(temp.toPath(), dst.toPath())
            return dst
        } finally { temp.delete() }
    }

    fun pick(data: Intent, folder: File): List<String> {
        folder.mkdirs()
        val selected = linkedSetOf<Uri>()
        data.clipData?.let { clip -> for (i in 0 until clip.itemCount) {
            clip.getItemAt(i).uri?.let(selected::add)
        } }
        data.data?.let(selected::add)
        return selected.map { uri -> copy(uri,folder,display(uri)).path }
    }

    fun tree(uri: Uri, parent: File): File {
        val first = DocumentsContract.getTreeDocumentId(uri)
        val name = display(DocumentsContract.buildDocumentUriUsingTree(uri, first)) ?: "导入工程"
        parent.mkdirs()
        val temp = java.nio.file.Files.createTempDirectory(parent.toPath(),".incoming-").toFile()
        val stack = ArrayDeque<Pair<String, File>>()
        val seen = mutableSetOf<String>()
        stack.add(first to temp)
        try {
            while (stack.isNotEmpty()) {
                val (id, dir) = stack.removeLast()
                if (!seen.add(id)) continue
                val children = DocumentsContract.buildChildDocumentsUriUsingTree(uri, id)
                val fields = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE)
                val cursor = resolver.query(children, fields, null, null, null) ?: error("无法读取目录")
                cursor.use {
                    while (it.moveToNext()) {
                        val child = it.getString(0)
                        val label = clean(it.getString(1))
                        if (it.getString(2) == Document.MIME_TYPE_DIR) {
                            val next = free(dir,label)
                            check(next.mkdir()) { "无法创建目录 $label" }
                            stack.add(child to next)
                        } else copy(DocumentsContract.buildDocumentUriUsingTree(uri,child),dir,label)
                    }
                }
            }
            val dst = projectName(parent,name)
            java.nio.file.Files.move(temp.toPath(),dst.toPath())
            return dst
        } finally {
            // Only the new, private, incomplete import is eligible for cleanup.
            if (temp.exists()) temp.deleteRecursively()
        }
    }

    private fun projectName(parent: File, name: String): File {
        val safe = clean(name.ifBlank { "BEM 工作区" }).let {
            if (it.startsWith(".incoming-")) "工程-${it.removePrefix(".incoming-")}" else it
        }
        // The workspace column uses SQLite NOCASE; two names differing only
        // by case must not silently open the first project's conversations.
        val used = parent.list().orEmpty().mapTo(mutableSetOf()) { it.lowercase() }
        var display = safe
        var suffix = 2
        while (display.lowercase() in used) display = "$safe (${suffix++})"
        return File(parent,display)
    }

    fun write(file: File, out: OutputStream) {
        if (file.isFile) {
            file.inputStream().use { it.copyTo(out,128 * 1024) }
            return
        }
        require(file.isDirectory)
        ZipOutputStream(out.buffered()).use { z ->
            file.walkTopDown().onEnter {
                it.name != ".git" && it.name != ".bemstudio" && !java.nio.file.Files.isSymbolicLink(it.toPath())
            }.filter { it.isFile && !java.nio.file.Files.isSymbolicLink(it.toPath()) }.forEach { src ->
                check(src.canonicalFile.toPath().startsWith(file.canonicalFile.toPath()))
                z.putNextEntry(ZipEntry(src.relativeTo(file).invariantSeparatorsPath))
                src.inputStream().use { it.copyTo(z,128 * 1024) }
                z.closeEntry()
            }
        }
    }

    fun save(file: File, uri: Uri) {
        val stream = resolver.openOutputStream(uri,"wt") ?: error("无法写入目标位置")
        stream.use { write(file,it) }
    }

    fun send(file: File, action: String): Intent {
        require(file.isFile)
        val blender = action == "openBlend"
        val install = action == "installBem"
        if (install) require(file.extension.lowercase() in setOf("bem", "zip"))
        if (blender) require(file.extension.equals("blend",ignoreCase=true))
        val folder = File(activity.cacheDir,"delivery")
        folder.mkdirs()
        folder.listFiles()?.filter { it.isFile && it.lastModified() < System.currentTimeMillis() - 86_400_000 }
            ?.forEach { it.delete() }
        val copy = free(folder,file.name)
        file.copyTo(copy, overwrite = false)
        val uri = FileProvider.getUriForFile(activity, activity.packageName+".exchange",copy)
        val intent = Intent(if (blender || install) Intent.ACTION_VIEW else Intent.ACTION_SEND).apply {
            if (blender) {
                setDataAndType(uri, "application/octet-stream")
                setPackage("org.blender.blender")
            } else if (install) {
                setDataAndType(uri, if(file.extension.equals("bem",true)) "application/x-bem" else "application/zip")
                setPackage("dev.betterendfield.next")
            } else {
                type = if (file.extension.equals("zip",true)) "application/zip" else "application/octet-stream"
                putExtra(Intent.EXTRA_STREAM,uri)
            }
            clipData = ClipData.newRawUri(file.name, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        return if (blender || install) intent else Intent.createChooser(intent, "分享 ${file.name}")
    }
}
