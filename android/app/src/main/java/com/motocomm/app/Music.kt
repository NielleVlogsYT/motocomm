@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.motocomm.app

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.audio.TeeAudioProcessor
import java.nio.ByteBuffer
import java.nio.ByteOrder

data class MusicState(val title: String? = null, val playing: Boolean = false, val tracks: Int = 0)

/** Plays files from the phone, and hands the same sound to [onSound] for the other riders. */
class Music(private val context: Context, onSound: (sample: Float, rate: Int) -> Unit, private val onChange: (MusicState) -> Unit, private val onPause: () -> Unit) {
    private val tap = TeeAudioProcessor(object : TeeAudioProcessor.AudioBufferSink {
        private var rate = 0
        private var channels = 0
        private var readable = false
        override fun flush(sampleRateHz: Int, channelCount: Int, encoding: Int) {
            rate = sampleRateHz
            channels = channelCount
            readable = encoding == C.ENCODING_PCM_16BIT && channelCount > 0
        }
        override fun handleBuffer(buffer: ByteBuffer) {
            if (!readable) return
            val pcm = buffer.order(ByteOrder.nativeOrder()).asShortBuffer()
            while (pcm.remaining() >= channels) {
                var x = 0f
                repeat(channels) { x += pcm.get() / 32768f }
                onSound(x / channels, rate)
            }
        }
    })

    private val player = ExoPlayer.Builder(context, object : DefaultRenderersFactory(context) {
        override fun buildAudioSink(context: Context, enableFloatOutput: Boolean, enableAudioTrackPlaybackParams: Boolean): AudioSink =
            DefaultAudioSink.Builder(context).setAudioProcessors(arrayOf(tap)).build()
    }).build()

    init {
        player.setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_VOICE_COMMUNICATION).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), false)
        player.repeatMode = Player.REPEAT_MODE_ALL
        player.addListener(object : Player.Listener {
            override fun onEvents(player: Player, events: Player.Events) {
                onChange(MusicState(player.currentMediaItem?.mediaMetadata?.title?.toString(), player.isPlaying, player.mediaItemCount))
                if (!player.isPlaying) onPause()
            }
        })
    }

    val position get() = player.currentPosition
    val duration get() = player.duration.coerceAtLeast(0)
    var volume by player::volume

    fun load(files: List<Uri>) {
        player.setMediaItems(files.map { uri ->
            MediaItem.Builder().setUri(uri)
                .setMediaMetadata(androidx.media3.common.MediaMetadata.Builder().setTitle(name(uri)).build())
                .build()
        })
        player.prepare()
        player.play()
    }

    fun playPause() {
        if (player.isPlaying) player.pause() else { player.prepare(); player.play() }
    }
    fun next() = player.seekToNext()
    fun previous() = player.seekToPrevious()
    fun seekTo(ms: Long) = player.seekTo(ms)
    fun stop() {
        player.stop()
        player.clearMediaItems()
    }

    private fun name(uri: Uri): String {
        val name = runCatching {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
        }.getOrNull() ?: uri.lastPathSegment ?: "Music"
        return name.substringBeforeLast('.')
    }
}
