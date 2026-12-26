package studio.betterendfield.bem

import android.content.Context
import android.net.ConnectivityManager
import android.system.Os
import android.util.Base64
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.security.KeyStore
import java.util.zip.ZipInputStream
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

/** Keystore material remains on the device. Only ciphertext is stored in SQLite. */
internal object StudioVault {
    private const val alias = "studio-vault-v1"

    @Synchronized
    fun transform(input: String, seal: Boolean): String {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val key = store.getKey(alias, null) as? SecretKey ?: run {
            check(seal) { "设备密钥不可用，请重新配置账号" }
            KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
                init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256).build())
            }.generateKey()
        }
        val raw = Base64.decode(input, Base64.NO_WRAP)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        val result = if (seal) {
            c.init(Cipher.ENCRYPT_MODE, key)
            c.iv + c.doFinal(raw)
        } else {
            check(raw.size >= 28)
            c.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, raw, 0, 12))
            c.doFinal(raw, 12, raw.size - 12)
        }
        return Base64.encodeToString(result, Base64.NO_WRAP)
    }
}

internal object StudioRuntime {
    /** Only remove our replaceable package staging directories. Never follow guest links. */
    private fun removeGenerated(dir: File) {
        if (java.nio.file.Files.isSymbolicLink(dir.toPath())) {
            dir.delete()
            return
        }
        if (dir.isDirectory) dir.listFiles()?.forEach(::removeGenerated)
        if (dir.exists()) check(dir.delete()) { "无法整理运行环境" }
    }

    private fun unpack(context: Context, dst: File) {
        val root = dst.canonicalFile
        check(root.mkdirs())
        val buffer = ByteArray(128 * 1024)
        ZipInputStream(context.assets.open("studio.zip").buffered()).use { zip ->
            while (true) {
                val item = zip.nextEntry ?: break
                val file = File(root, item.name).canonicalFile
                require(file.toPath().startsWith(root.toPath()))
                if (item.isDirectory) file.mkdirs() else {
                    file.parentFile!!.mkdirs()
                    file.outputStream().buffered().use { out ->
                        while (true) {
                            val n = zip.read(buffer)
                            if (n < 0) break
                            out.write(buffer, 0, n)
                        }
                    }
                }
                zip.closeEntry()
            }
        }
        // App-managed scripts are interpreted by the packaged Linux tools.
        val linux = File(root, "linux")
        for (p in listOf(".studio-lib","root","dev","proc","tmp","run","opt/bem","opt/studio","data")) {
            File(linux, p).mkdirs()
        }
        File(root, "tmp").mkdirs()
        File(root, "android-libs").mkdirs()
        Os.symlink(File(context.applicationInfo.nativeLibraryDir, "libtalloc.so").path,
            File(root,"android-libs/libtalloc.so.2").path)
        val links = JSONObject(File(root, "links.json").readText())
        val entries = links.keys().asSequence().map { it to links.getString(it) }.toList()
        for ((name, _) in entries) {
            val path = linux.toPath().resolve(name).normalize()
            require(path.startsWith(linux.toPath()))
            path.parent.toFile().mkdirs()
        }
        for ((name, target) in entries) {
            val file = File(linux, name)
            check(file.parentFile!!.canonicalFile.toPath().startsWith(linux.toPath()))
            Os.symlink(target, file.path)
        }
        File(linux, "usr/bin/bem-tools").setExecutable(true, true)
    }

    @Synchronized
    fun prepare(context: Context, profile: File): String {
        val libs = context.applicationInfo.nativeLibraryDir
        val active = File(profile,"runtime")
        val version = context.packageManager.getPackageInfo(context.packageName,0).lastUpdateTime.toString() + "|" + libs
        val stage = File(profile, "runtime-next")
        val prior = File(profile, "runtime-prior")
        if (!active.exists() && prior.exists()) check(prior.renameTo(active))
        if (File(active,".installed").takeIf(File::isFile)?.readText() != version ||
            !File(active,"linux/etc/passwd").isFile || !File(active,"bem-tools/bem_tool.py").isFile) {
            removeGenerated(stage)
            unpack(context, stage)
            File(stage,".installed").writeText(version)
            removeGenerated(prior)
            if (active.exists()) check(active.renameTo(prior))
            if (!stage.renameTo(active)) {
                prior.renameTo(active)
                error("安装运行环境失败，原工程仍保留")
            }
            runCatching { removeGenerated(prior) }
        }
        // A missing network must not prevent local conversion and preview.
        if (File(active, "blender-headless.json").isFile) {
            // A guest-visible user directory survives replacing the Linux distribution.
            File(profile,"blender-user").mkdirs()
            File(active,"linux/root/.config/blender/5.1").mkdirs()
        }
        runCatching { updateNetwork(context, profile) }
        return libs
    }

    fun updateNetwork(context: Context, profile: File) {
        val cm = context.getSystemService(ConnectivityManager::class.java)
        val servers = cm.getLinkProperties(cm.activeNetwork)?.dnsServers.orEmpty()
        val contents = servers.mapNotNull { it.hostAddress?.substringBefore('%') }
            .distinct().take(3).joinToString("") { "nameserver $it\n" }
        // Follow the active network instead of sending queries to a hard-coded resolver.
        val dest = File(profile, "runtime/linux/etc/resolv.conf")
        if (contents.isNotEmpty() && dest.parentFile!!.isDirectory) {
            val tmp = File.createTempFile("dns", ".tmp", dest.parentFile)
            try {
                tmp.writeText(contents)
                Os.rename(tmp.path, dest.path)
            } finally { tmp.delete() }
        }
    }
}
