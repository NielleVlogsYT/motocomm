package com.motocomm.app

import android.graphics.Bitmap
import android.net.Uri
import android.os.SystemClock
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.DataOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.sin

/**
 * One ride with a rider in the web app, who is already live in the room.
 * Started by test/android.js, which checks what the web rider hears.
 */
@RunWith(AndroidJUnit4::class)
class RideTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext
    private val args = InstrumentationRegistry.getArguments()
    private val state get() = app.intercom.state.value

    private fun wait(what: String, seconds: Int = 20, done: () -> Boolean) {
        val until = SystemClock.elapsedRealtime() + seconds * 1000
        while (!done()) {
            assertTrue("timed out: $what, $state", SystemClock.elapsedRealtime() < until)
            SystemClock.sleep(100)
        }
    }

    private fun screenshot(name: String) {
        ui.waitForIdle()
        val file = File(app.getExternalFilesDir(null), "$name.png")
        file.outputStream().use { instrumentation.uiAutomation.takeScreenshot().compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun tone(): File {
        val rate = 44100
        val n = rate * 20
        val b = ByteBuffer.allocate(44 + n * 2).order(ByteOrder.LITTLE_ENDIAN)
        b.put("RIFF".toByteArray()).putInt(36 + n * 2).put("WAVEfmt ".toByteArray()).putInt(16).putShort(1).putShort(1)
            .putInt(rate).putInt(rate * 2).putShort(2).putShort(16).put("data".toByteArray()).putInt(n * 2)
        for (i in 0 until n) b.putShort((9000 * sin(2 * PI * 440 * i / rate)).toInt().toShort())
        return File(app.cacheDir, "Road song.wav").apply { DataOutputStream(outputStream()).use { it.write(b.array()) } }
    }

    @Test fun ride() {
        val direct = args.getString("link") != "server"
        instrumentation.uiAutomation.grantRuntimePermission(app.packageName, android.Manifest.permission.RECORD_AUDIO)
        ui.onNodeWithText("Your name").performTextInput("Droid")
        ui.onNodeWithText("Server address or invite link").run { performTextClearance(); performTextInput("${args.getString("server")}/?room=${args.getString("room")}") }
        screenshot("1-lobby")
        ui.onNodeWithText("Join room").performScrollTo().performClick()
        wait("joined") { state.room == args.getString("room") && state.riders.size == 2 }

        app.intercom.testBeeps = true
        ui.onNodeWithText("GO LIVE").performClick()
        wait("voice link") { state.live && state.riders.first { !it.isMe }.link == if (direct) Link.DIRECT else Link.SERVER }
        if (direct) wait("hearing the web rider") { app.intercom.heardVoice > 0 }
        screenshot("2-room")

        instrumentation.runOnMainSync { app.intercom.loadMusic(listOf(Uri.fromFile(tone()))) }
        wait("music") { state.music.playing }
        assertEquals("Road song", state.music.title)

        // Screen off: the web rider keeps checking that sound arrives.
        if (args.getString("screenOff") == "1") {
            SystemClock.sleep(3000)
            instrumentation.uiAutomation.executeShellCommand("input keyevent KEYCODE_SLEEP").close()
            SystemClock.sleep(25_000)
            instrumentation.uiAutomation.executeShellCommand("input keyevent KEYCODE_WAKEUP").close()
            instrumentation.uiAutomation.executeShellCommand("wm dismiss-keyguard").close()
            SystemClock.sleep(1000)
        } else SystemClock.sleep(8000)
        assertTrue("still connected: $state", state.connected && state.live)

        // Standby and live again, after which the web rider leaves and this phone stays live alone.
        instrumentation.runOnMainSync { app.intercom.goStandby() }
        SystemClock.sleep(1000)
        instrumentation.runOnMainSync { app.intercom.goLive() }
        wait("voice link after standby") { state.riders.any { !it.isMe && it.link != Link.CONNECTING } }
        wait("web rider left") { state.riders.size == 1 }
        SystemClock.sleep(2000)
        assertTrue("alone but live: $state", state.connected && state.live)
        instrumentation.runOnMainSync { app.intercom.leave() }
        wait("left") { state.room == null }
    }
}
