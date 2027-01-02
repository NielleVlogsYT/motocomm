package com.motocomm.app

import android.app.Service
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Binder
import android.os.IBinder
import android.os.Process
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.zip.ZipInputStream

/** Something the rider can fix; the text is shown to them. */
class Problem(message: String) : Exception(message)

/** Runs the server on this phone, for rides without internet. */
class Host(private val app: Context, private val scope: CoroutineScope, private val onCrash: () -> Unit) {
    private var link: ServiceConnection? = null
    private var port = 0
    private var stopping: Job? = null

    /** Returns the address for riders on the same network. */
    suspend fun start(): String {
        stopping?.cancel()
        val ip = ownAddress(app) ?: throw Problem("Turn on this phone's hotspot, or connect to a router's Wi-Fi, and try again.")
        if (link == null) {
            port = withContext(Dispatchers.IO) { freePort() }
            val l = object : ServiceConnection {
                override fun onServiceConnected(name: ComponentName?, service: IBinder?) = Unit
                override fun onServiceDisconnected(name: ComponentName?) {
                    Log.e("motocomm", "the room's server stopped: " + runCatching { File(app.filesDir, "host.log").readText().takeLast(3000) }.getOrNull())
                    stop()
                    onCrash()
                }
            }
            link = l
            app.bindService(Intent(app, HostService::class.java).putExtra("port", port), l, Context.BIND_AUTO_CREATE or Context.BIND_IMPORTANT)
        }
        repeat(150) { // the first time it unpacks the server and makes a certificate
            if (answers()) return "https://$ip:$port"
            if (link == null) throw Problem("This phone can't host a room. Let another Android phone create it.")
            delay(200)
        }
        stop()
        throw Problem("Could not start the room on this phone. Close other apps and try again.")
    }

    /** A moment later, so the riders still hear that the room ended. */
    fun stopSoon() {
        stopping = scope.launch { delay(1500); stop() }
    }

    private fun stop() {
        link?.let { runCatching { app.unbindService(it) } }
        link = null
    }

    private suspend fun answers() = withContext(Dispatchers.IO) {
        runCatching { Socket().use { it.connect(InetSocketAddress("127.0.0.1", port), 500) } }.isSuccess
    }

    private fun freePort() = runCatching { ServerSocket(3000).use { it.localPort } }.getOrElse { ServerSocket(0).use { it.localPort } }
}

class HostService : Service() {
    private external fun startNode(args: Array<String>, log: String): Int

    override fun onBind(intent: Intent): IBinder {
        val port = intent.getIntExtra("port", 3000)
        // Node.js needs more stack than Android gives a thread.
        Thread(null, { serve(port) }, "server", 4L shl 20).start()
        return Binder()
    }

    override fun onUnbind(intent: Intent?): Boolean {
        Process.killProcess(Process.myPid()) // the only way to stop Node.js
        return false
    }

    private fun serve(port: Int) {
        val log = File(filesDir, "host.log")
        try {
            val dir = unpack()
            System.loadLibrary("motocomm-host")
            startNode(arrayOf("node", File(dir, "host.js").path, "$port"), log.path)
        } catch (e: Throwable) { // also a library that doesn't load
            Log.e("motocomm", "server failed", e)
        }
        Process.killProcess(Process.myPid())
    }

    /** The server's files, unpacked again after an update. The certificate stays. */
    private fun unpack(): File {
        val dir = File(filesDir, "host")
        val done = File(dir, "version")
        val version = packageManager.getPackageInfo(packageName, 0).lastUpdateTime.toString()
        if (done.exists() && done.readText() == version) return dir
        ZipInputStream(assets.open("host.zip").buffered()).use { zip ->
            while (true) {
                val entry = zip.nextEntry ?: break
                File(dir, entry.name).apply { parentFile!!.mkdirs() }.outputStream().use { zip.copyTo(it) }
            }
        }
        val media = File(dir, "public/media").apply { mkdirs() }
        for (name in listOf("night-ride.mp4", "night-ride.jpg")) assets.open(name).use { from -> File(media, name).outputStream().use { from.copyTo(it) } }
        done.writeText(version)
        return dir
    }
}
