package com.motocomm.app

import android.graphics.Bitmap
import android.net.Uri
import android.os.SystemClock
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.BeforeClass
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

    private fun tap(text: String) = ui.onNodeWithText(text).performScrollTo().performClick()
    private fun type(field: String, text: String) = ui.onNodeWithText(field).performScrollTo().performTextInput(text)

    /** From the welcome to the choice of connection, once with a new account and once with the same one. */
    private fun logIn(new: Boolean) {
        screenshot("1-welcome")
        tap(if (new) "Create account" else "Log in")
        if (new) {
            type("Your name", "Droid")
            type("Motorcycle (optional)", "Honda Click 125")
        }
        type("Email", "droid@example.com")
        type("Password", "long enough")
        ui.onNodeWithText("Password").performImeAction()
        wait("logged in") { state.account != null && !state.busy }
        assertEquals("Honda Click 125", state.account!!.bike) // from the database
    }

    /** This phone runs the room; a rider joins with the code. */
    private fun hostRoom() {
        ui.onNodeWithText("Create room").performScrollTo()
        screenshot("3-create")
        tap("Create room")
        wait("room on this phone", 60) { state.room != null && state.riders.isNotEmpty() }
        assertTrue("$state", state.hosting && state.isHost && state.room!!.length == 4)
        File(app.getExternalFilesDir(null), "room.txt").writeText("${state.room} ${state.server.substringAfterLast(':')}")
        ui.onNodeWithText("Invite").performClick()
        screenshot("4-invite")
        ui.onNodeWithText("Done").performClick()
        wait("web rider", 60) { state.riders.size == 2 }
        app.intercom.testBeeps = true
        tap("GO LIVE")
        wait("voice link") { state.live && state.riders.first { !it.isMe }.link != Link.CONNECTING }
        SystemClock.sleep(12_000)
        assertTrue("still connected: $state", state.connected && state.live)
        instrumentation.runOnMainSync { app.intercom.leave() }
        wait("left") { state.room == null }
    }

    @Test fun ride() {
        val kind = args.getString("ride")!!
        instrumentation.uiAutomation.grantRuntimePermission(app.packageName, android.Manifest.permission.RECORD_AUDIO)
        logIn(new = kind == "direct" || kind == "online") // the others use the first ride's account
        screenshot("2-connection")
        tap(when (kind) { "online" -> "Mobile data"; "server" -> "Router"; else -> "Hotspot" })
        if (kind == "host") return hostRoom()

        // Only the code: the app finds the server.
        type("Room code", args.getString("room")!!.lowercase())
        screenshot("3-join")
        tap("Join room")
        wait("joined") { state.room == args.getString("room") && state.riders.size == 2 }

        app.intercom.testBeeps = true
        ui.onNodeWithText("GO LIVE").performClick()
        wait("voice link") { state.live && state.riders.first { !it.isMe }.link == if (kind == "server") Link.SERVER else Link.DIRECT }
        if (kind != "server") wait("hearing the web rider") { app.intercom.heardVoice > 0 }
        screenshot("5-room")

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

    companion object {
        /** Before the app opens: a stand-in for Google's login, and an online server of our own. */
        @BeforeClass @JvmStatic fun servers() {
            val args = InstrumentationRegistry.getArguments()
            InstrumentationRegistry.getInstrumentation().run {
                runOnMainSync {
                    targetContext.intercom.accounts.testServer = args.getString("google")
                    args.getString("server")?.let { targetContext.intercom.onlineServer = it }
                }
            }
        }
    }
}
