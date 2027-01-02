package com.motocomm.app

import java.net.URI
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/** What a rider typed or pasted: a server address, maybe with a room code in it. */
data class Invite(val server: String, val room: String?)

fun cleanCode(raw: String) = raw.uppercase().filter { it in 'A'..'Z' || it in '0'..'9' }.take(6)

fun parseInvite(raw: String): Invite? {
    val text = raw.trim()
    if (text.isEmpty()) return null
    val uri = runCatching { URI(if ("://" in text) text else "https://$text") }.getOrNull() ?: return null
    val host = uri.host ?: return null
    if (uri.scheme != "https" && uri.scheme != "http") return null
    val port = if (uri.port > 0) ":${uri.port}" else ""
    val room = uri.rawQuery?.split('&')?.firstOrNull { it.startsWith("room=") }?.removePrefix("room=")?.let(::cleanCode)
    return Invite("https://$host$port", room?.takeIf { it.isNotEmpty() }) // the server is never reached without encryption
}

/** A numeric address inside a hotspot or home network, as opposed to a server on the internet. */
fun isLocalNetwork(host: String): Boolean {
    val n = host.split('.').map { it.toIntOrNull() ?: return false }
    if (n.size != 4 || n.any { it !in 0..255 }) return false
    return n[0] == 10 || n[0] == 127 || (n[0] == 172 && n[1] in 16..31) || (n[0] == 192 && n[1] == 168)
}

/**
 * Voice and music settings for the copy of my call description that the other
 * rider gets: their encoder is what reads them. Only the web app sends music in
 * the call itself, so its section is found by the stream it belongs to.
 */
fun tuneOpus(mySdp: String, theirSdp: String?, theirMusicStream: String?): String {
    fun sections(sdp: String) = sdp.split(Regex("(?=m=)")).drop(1)
    fun mid(section: String) = Regex("a=mid:(\\S+)").find(section)?.groupValues?.get(1)
    val musicMid = theirMusicStream?.let { stream -> sections(theirSdp ?: "").firstOrNull { "a=msid:$stream" in it }?.let(::mid) }
    return mySdp.split(Regex("(?=m=)")).joinToString("") { section ->
        val pt = Regex("a=rtpmap:(\\d+) opus/48000/2").find(section)?.groupValues?.get(1) ?: return@joinToString section
        val params = if (musicMid != null && mid(section) == musicMid) "stereo=1;maxaveragebitrate=128000" else "maxaveragebitrate=48000;useinbandfec=1"
        val names = params.split(';').map { it.substringBefore('=') }
        val old = Regex("a=fmtp:$pt ([^\r\n]*)").find(section)
        if (old == null) return@joinToString section.replace(Regex("(a=rtpmap:$pt [^\r\n]*)"), "$1\r\na=fmtp:$pt $params")
        val kept = old.groupValues[1].split(';').map { it.trim() }.filter { it.isNotEmpty() && it.substringBefore('=') !in names && it.substringBefore('=') != "usedtx" }
        section.replace(old.value, "a=fmtp:$pt ${(kept + params).joinToString(";")}")
    }
}

/** ~40 ms of sound on its way to the server. [end] marks the last one before silence. */
class PcmChunk(val kind: String, val rate: Double, val end: Boolean, val data: ByteArray)

/** Cuts live audio into chunks for the server route and skips long silence. Same as PcmSender in pcm-worklet.js. */
class PcmChunker(private val kind: String, private val wantedRate: Int, private val send: (PcmChunk) -> Unit) {
    private var inputRate = 0
    private var step = 1
    private var out = ShortArray(0)
    private var n = 0
    private var k = 0
    private var sum = 0f
    private var peak = 0f
    private var left = 0

    /** One mono sample between -1 and 1. */
    fun add(sample: Float, sampleRate: Int) {
        if (sampleRate != inputRate) {
            inputRate = sampleRate
            step = max(1, sampleRate / wantedRate)
            out = ShortArray((sampleRate.toDouble() / step * 0.04).toInt())
            n = 0; k = 0; sum = 0f
        }
        sum += sample // averaging while stepping down doubles as a low-pass filter
        if (++k < step) return
        val v = (sum / step).coerceIn(-1f, 1f)
        sum = 0f; k = 0
        peak = max(peak, abs(v))
        out[n++] = (v * 32767).toInt().toShort()
        if (n == out.size) finish()
    }

    /** The sound stopped (music paused): tell the listener this silence is meant. */
    fun stop() {
        if (left == 0 && n == 0) return
        out.fill(0, n)
        left = 1; peak = 0f
        finish()
    }

    private fun finish() {
        if (peak > 0.001f) left = HANGOVER + 1
        if (left > 0) {
            left--
            val bytes = ByteArray(out.size * 2)
            out.forEachIndexed { i, s -> bytes[i * 2] = s.toByte(); bytes[i * 2 + 1] = (s.toInt() shr 8).toByte() }
            send(PcmChunk(kind, inputRate.toDouble() / step, left == 0, bytes))
        }
        n = 0; peak = 0f
    }

    private companion object { const val HANGOVER = 12 } // silent chunks still sent after a sound (~0.5 s)
}

/**
 * Plays received chunks as one stream, behind a buffer that grows when the
 * network stalls. Same as PcmPlayer in pcm-worklet.js.
 */
class JitterBuffer(private val limit: Float, private val least: Double, private val most: Double) {
    private val queue = ArrayDeque<FloatArray>()
    private var buffer = least
    private var held = 0
    private var pos = 0.0
    private var rate = 24000.0
    private var ended = true
    private var playing = false
    private var calm = 0.0
    private var fade = 0f
    private var level = 0f
    private var last = 0f

    @Synchronized
    fun push(chunkRate: Double, end: Boolean, data: ByteArray) {
        val pcm = FloatArray(data.size / 2) { ((data[it * 2].toInt() and 0xff) or (data[it * 2 + 1].toInt() shl 8)) / 32768f }
        if (pcm.isEmpty()) return
        rate = chunkRate
        queue.addLast(pcm)
        held += pcm.size
        ended = end
        // Catch up where nobody hears it: skip silence while there is more queued than needed.
        if (queue.size > 1 && held > rate * (buffer + 0.08) && pcm.all { abs(it) < 0.001f }) held -= queue.removeLast().size
        while (queue.size > 1 && held > rate * most) drop() // too far behind: jump to the newest audio
    }

    private fun drop() {
        held -= queue.removeFirst().size
        pos = 0.0
    }

    /** Adds this stream to [mix]. Returns the loudest sample added, before [gain]. */
    @Synchronized
    fun mixInto(mix: FloatArray, outRate: Int, gain: Float): Float {
        if (!playing && held >= rate * buffer) playing = true
        calm += mix.size.toDouble() / outRate
        if (calm > 10) { calm = 0.0; buffer = max(least, buffer * 0.8) }
        // Without silence to skip, catch up by playing 1% faster, too little to notice.
        val speed = (if (held > rate * (buffer + 0.1)) 1.01 else 1.0) * rate / outRate
        var peak = 0f
        for (i in mix.indices) {
            while (queue.isNotEmpty() && pos >= queue.first().size) {
                val over = pos - queue.first().size
                drop()
                pos = over
            }
            if (queue.isEmpty() && playing) {
                playing = false
                fade = 0f
                if (!ended) { calm = 0.0; buffer = min(most * 0.6, buffer * 1.5) } // the network stalled
            }
            if (!playing) { last *= 0.98f; mix[i] += last * gain; continue }
            val now = queue.first()
            val at = floor(pos).toInt()
            val next = if (at + 1 < now.size) now[at + 1] else if (queue.size > 1) queue[1][0] else now[at]
            val x = now[at] + (next - now[at]) * (pos - at).toFloat()
            level = max(abs(x), level * 0.9998f)
            fade = min(1f, fade + 0.005f)
            last = x * fade * (if (level > limit) limit / level else 1f)
            peak = max(peak, abs(last))
            mix[i] += last * gain
            pos += speed
        }
        return peak
    }
}
