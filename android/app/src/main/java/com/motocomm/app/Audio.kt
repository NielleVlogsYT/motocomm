package com.motocomm.app

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Process
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread

const val SPEECH_LEVEL = 0.015f // loudness that counts as someone talking
const val OUT_RATE = 48000

/** Plays everything that arrives through the server, mixed into one output. */
class PcmOutput(private val onVoice: () -> Unit) {
    private class Lane(val kind: String) {
        val jitter = if (kind == "voice") JitterBuffer(0.5f, 0.12, 0.6) else JitterBuffer(1f, 0.4, 1.2)
        @Volatile var gain = 1f
    }

    private val lanes = ConcurrentHashMap<Pair<String, String>, Lane>()
    private var player: Thread? = null

    @Synchronized
    fun push(rider: String, kind: String, rate: Double, end: Boolean, data: ByteArray, gain: Float) {
        lanes.getOrPut(rider to kind) { Lane(kind).also { it.gain = gain } }.jitter.push(rate, end, data)
        if (player == null) player = thread(name = "pcm-output") { play() }
    }

    fun setMusicGain(rider: String, gain: Float) { lanes[rider to "music"]?.gain = gain }

    @Synchronized
    fun remove(rider: String) { lanes.keys.removeAll { it.first == rider } }

    @Synchronized
    fun clear() = lanes.clear()

    private fun play() {
        Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
        val format = AudioFormat.Builder().setSampleRate(OUT_RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT).build()
        val track = AudioTrack.Builder().setAudioAttributes(callAudio).setAudioFormat(format)
            .setBufferSizeInBytes(2 * AudioTrack.getMinBufferSize(OUT_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT))
            .build()
        val mix = FloatArray(OUT_RATE / 50)
        val out = ShortArray(mix.size)
        try {
            track.play()
            while (true) {
                synchronized(this) { if (lanes.isEmpty()) { player = null; return } }
                mix.fill(0f)
                for (lane in lanes.values) {
                    val peak = lane.jitter.mixInto(mix, OUT_RATE, lane.gain)
                    if (lane.kind == "voice" && peak > SPEECH_LEVEL * 2) onVoice()
                }
                for (i in mix.indices) out[i] = (mix[i].coerceIn(-1f, 1f) * 32767).toInt().toShort()
                if (track.write(out, 0, out.size) < 0) break // output device went away
            }
        } finally {
            track.release()
        }
        synchronized(this) { player = null } // the next chunk opens a new output
    }
}

/** Voice and music share the call's volume, so the phone treats them alike. */
val callAudio: AudioAttributes = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
    .build()

/**
 * Sends sound to the headset and uses its microphone: Bluetooth first, then a
 * cable, then the loudspeaker. Follows devices that connect or drop mid-ride.
 */
class AudioRoutes(context: Context, private val onChange: (names: List<String>, current: String) -> Unit) {
    private val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val handler = Handler(Looper.getMainLooper())
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN).setAudioAttributes(callAudio)
        .setOnAudioFocusChangeListener({ if (it == AudioManager.AUDIOFOCUS_GAIN) route() }, handler) // back from a phone call
        .build()
    private val devices = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(added: Array<AudioDeviceInfo>) = routeSoon()
        override fun onAudioDevicesRemoved(removed: Array<AudioDeviceInfo>) = routeSoon()
    }
    private val routeTask = Runnable { route() }
    private var active = false

    /** The rider's own choice by name, or null for automatic. Needs Android 12. */
    var choice: String? = null
        set(value) { field = value; if (active) route() }

    fun start() {
        if (active) return
        active = true
        am.requestAudioFocus(focus)
        am.registerAudioDeviceCallback(devices, handler)
        route()
    }

    fun stop() {
        if (!active) return
        active = false
        handler.removeCallbacks(routeTask)
        am.unregisterAudioDeviceCallback(devices)
        if (Build.VERSION.SDK_INT >= 31) am.clearCommunicationDevice() else oldRoute(bluetooth = false, speaker = false)
        am.mode = AudioManager.MODE_NORMAL
        am.abandonAudioFocusRequest(focus)
    }

    private fun routeSoon() { // a headset appears in several steps
        handler.removeCallbacks(routeTask)
        handler.postDelayed(routeTask, 800)
    }

    private fun route() {
        if (!active) return
        am.mode = AudioManager.MODE_IN_COMMUNICATION
        if (Build.VERSION.SDK_INT >= 31) {
            val all = am.availableCommunicationDevices.filter { it.type != AudioDeviceInfo.TYPE_BUILTIN_EARPIECE }
            val order = all.sortedBy { if (label(it) == choice) -1 else RANK.indexOf(it.type).let { r -> if (r < 0) RANK.size else r } }
            val used = order.firstOrNull { runCatching { am.setCommunicationDevice(it) }.getOrDefault(false) }
            onChange(all.map(::label).distinct(), used?.let(::label) ?: "Phone")
        } else {
            val types = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).map { it.type }
            val bluetooth = AudioDeviceInfo.TYPE_BLUETOOTH_SCO in types && am.isBluetoothScoAvailableOffCall
            val cable = types.any { it == AudioDeviceInfo.TYPE_WIRED_HEADSET || it == AudioDeviceInfo.TYPE_WIRED_HEADPHONES || it == AudioDeviceInfo.TYPE_USB_HEADSET }
            oldRoute(bluetooth, speaker = !bluetooth && !cable)
            onChange(emptyList(), if (bluetooth) "Bluetooth headset" else if (cable) "Headset" else "Loudspeaker")
        }
    }

    @Suppress("DEPRECATION")
    private fun oldRoute(bluetooth: Boolean, speaker: Boolean) {
        if (bluetooth) am.startBluetoothSco() else am.stopBluetoothSco()
        am.isBluetoothScoOn = bluetooth
        am.isSpeakerphoneOn = speaker
    }

    private fun label(d: AudioDeviceInfo) = when (d.type) {
        AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "Loudspeaker"
        AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES -> "Cable headset"
        else -> d.productName?.toString()?.takeIf { it.isNotBlank() } ?: "Headset"
    }

    private companion object {
        val RANK = listOf(
            AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_HEARING_AID,
            AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
            AudioDeviceInfo.TYPE_BUILTIN_SPEAKER,
        )
    }
}
