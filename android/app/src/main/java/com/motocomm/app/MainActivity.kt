package com.motocomm.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.location.LocationListener
import android.location.LocationManager
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import kotlinx.coroutines.delay
import kotlin.math.roundToInt

private val Muted = Color(0xFFAAB5C1)
private val Green = Color(0xFF1DB954)
private val GreenText = Color(0xFF3FD98C)
private val Warn = Color(0xFFFFD166)
private val Red = Color(0xFFDC2626)

private val Colors = darkColorScheme(
    primary = Green, onPrimary = Color(0xFF06130A),
    background = Color(0xFF0E1116), onBackground = Color(0xFFF5F7FA),
    surface = Color(0xFF141920), onSurface = Color(0xFFF5F7FA),
    surfaceContainer = Color(0xFF1B212A), surfaceContainerHigh = Color(0xFF1B212A),
    onSurfaceVariant = Muted, outline = Color(0xFF627182), outlineVariant = Color(0xFF3A4450),
    secondaryContainer = Color(0xFF3A4450), surfaceContainerHighest = Color(0xFF3A4450),
    error = Color(0xFFF87171),
)

class MainActivity : ComponentActivity() {
    private var linkCode by mutableStateOf("")

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(SystemBarStyle.dark(0), SystemBarStyle.dark(0))
        volumeControlStream = AudioManager.STREAM_VOICE_CALL
        if (savedInstanceState == null) openLink(intent)
        intercom.restore()
        setContent {
            MaterialTheme(colorScheme = Colors) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    val state by intercom.state.collectAsState()
                    Column(
                        Modifier.safeDrawingPadding().verticalScroll(rememberScrollState()).padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(16.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        if (state.room == null) Lobby(state, intercom, linkCode) else Room(state, intercom)
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        openLink(intent)
    }

    /** From the web page: fills in the address and the code. Joining stays the rider's own tap. */
    private fun openLink(intent: Intent?) {
        val link = intent?.data?.takeIf { it.scheme == "motocomm" } ?: return
        if (intercom.state.value.room != null) return
        link.getQueryParameter("server")?.let(::parseInvite)?.let { intercom.setServer(it.server) }
        linkCode = cleanCode(link.getQueryParameter("room") ?: "")
    }
}

// ---------- Lobby ----------

@Composable
private fun Lobby(state: UiState, intercom: Intercom, linkCode: String) {
    var code by rememberSaveable(linkCode) { mutableStateOf(linkCode) }
    Row(Modifier.padding(top = 24.dp).semantics { heading() }) {
        Text("Moto", fontSize = 40.sp, fontWeight = FontWeight.ExtraBold)
        Text("Comm", fontSize = 40.sp, fontWeight = FontWeight.ExtraBold, color = GreenText)
    }
    Text("Group intercom for riders", color = Muted)
    Panel {
        OutlinedTextField(
            state.name, intercom::setName, Modifier.fillMaxWidth(), label = { Text("Your name") }, singleLine = true,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Next),
        )
        OutlinedTextField(
            state.server,
            { text ->
                // A pasted invite link fills in the code too.
                val invite = parseInvite(text)
                if (invite?.room != null) { code = invite.room; intercom.setServer(invite.server) } else intercom.setServer(text)
            },
            Modifier.fillMaxWidth(), label = { Text("Server address or invite link") }, singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next),
        )
    }
    Panel {
        OutlinedTextField(
            code, { code = cleanCode(it) }, Modifier.fillMaxWidth(), label = { Text("Room code") }, singleLine = true,
            textStyle = MaterialTheme.typography.headlineMedium.copy(fontWeight = FontWeight.ExtraBold, textAlign = TextAlign.Center, letterSpacing = 6.sp),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, autoCorrectEnabled = false, imeAction = ImeAction.Go),
            keyboardActions = KeyboardActions(onGo = { if (code.length >= 4) intercom.join(code) }),
        )
        BigButton("Join room", enabled = code.length >= 4 && !state.busy) { intercom.join(code) }
    }
    Panel {
        Text("No code yet?", color = Muted)
        BigButton("Create room", enabled = !state.busy, filled = false) { intercom.create() }
    }
    val status = state.message ?: if (state.busy) "Connecting…" else ""
    Text(
        status, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, textAlign = TextAlign.Center,
        color = if (state.busy) Muted else MaterialTheme.colorScheme.error,
    )
    if (state.busy) SmallButton("Cancel") { intercom.cancelEnter() }
}

// ---------- Room ----------

private class Confirm(val title: String, val text: String, val action: String, val run: () -> Unit)

@Composable
private fun Room(state: UiState, intercom: Intercom) {
    var confirm by remember { mutableStateOf<Confirm?>(null) }
    var invite by remember { mutableStateOf(false) }
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(Unit) { keyboard?.hide() } // still open from typing the code

    Row(Modifier.fillMaxWidth().widthIn(max = 640.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            state.room ?: "", Modifier.weight(1f).semantics { contentDescription = "Room code ${state.room?.toList()?.joinToString(" ")}" },
            fontSize = 28.sp, fontWeight = FontWeight.ExtraBold, letterSpacing = 4.sp, color = GreenText, maxLines = 1,
        )
        if (!state.locked) SmallButton("Invite") { invite = true }
        SmallButton("Leave") {
            confirm = Confirm("Leave the room?", "You can rejoin with the code while the room is open.", "Leave room") { intercom.leave() }
        }
    }
    if (!state.connected) {
        Text(
            "Connection lost. Reconnecting…", Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Assertive }
                .background(Color(0xFF3A3218), RoundedCornerShape(12.dp)).padding(14.dp),
            color = Warn, fontWeight = FontWeight.SemiBold,
        )
    }

    VoicePanel(state, intercom)
    RidersPanel(state, intercom) { confirm = it }
    SpeedPanel()
    MusicPanel(state, intercom)

    if (invite) InviteDialog(state) { invite = false }
    confirm?.let { c ->
        AlertDialog(
            onDismissRequest = { confirm = null },
            title = { Text(c.title) }, text = { Text(c.text) },
            confirmButton = { Button({ confirm = null; c.run() }, colors = ButtonDefaults.buttonColors(Red, Color.White)) { Text(c.action) } },
            dismissButton = { TextButton({ confirm = null }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun VoicePanel(state: UiState, intercom: Intercom) {
    val context = LocalContext.current
    var denied by remember { mutableStateOf(false) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { got ->
        denied = got[Manifest.permission.RECORD_AUDIO] == false
        if (!denied) intercom.goLive()
    }
    Panel {
        Button(
            {
                if (state.live) intercom.goStandby()
                else if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) { denied = false; intercom.goLive() }
                else ask.launch(buildList {
                    add(Manifest.permission.RECORD_AUDIO)
                    if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS) // mute button on the lock screen
                }.toTypedArray())
            },
            Modifier.fillMaxWidth().height(112.dp), shape = RoundedCornerShape(20.dp),
            colors = if (state.live) ButtonDefaults.buttonColors(Color(0xFF3A4450), Color.White) else ButtonDefaults.buttonColors(),
        ) { Text(if (state.live) "GO STANDBY" else "GO LIVE", fontSize = 28.sp, fontWeight = FontWeight.ExtraBold) }

        val others = state.riders.filter { !it.isMe }
        val waiting = others.filter { it.link == Link.CONNECTING }
        val (text, color) = when {
            denied -> "Microphone blocked. Allow it for MotoComm in Android's settings." to MaterialTheme.colorScheme.error
            state.message != null -> state.message to MaterialTheme.colorScheme.error
            !state.live -> "Standby. You hear the others, they don't hear you." to Muted
            state.muted -> "Live, but your microphone is muted" to Warn
            others.isEmpty() -> "Live, waiting for other riders" to Muted
            waiting.isNotEmpty() -> "Live, connecting voice to ${waiting.joinToString { it.name }}…" to Warn
            else -> "Live, everyone in the room can hear you" to GreenText
        }
        Text(text, Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite }, color = color, textAlign = TextAlign.Center)

        if (state.live) BigButton(if (state.muted) "Unmute mic" else "Mute mic", filled = state.muted) { intercom.setMuted(!state.muted) }
        HeadsetPicker(state, intercom)
        Level("Microphone level", state.micLevel, 2f, intercom::setMicLevel)
    }
}

@Composable
private fun HeadsetPicker(state: UiState, intercom: Intercom) {
    if (state.headset.isEmpty()) return
    var open by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text("Sound and mic", Modifier.weight(1f), color = Muted)
        if (state.headsets.size < 2) { Text(state.headset); return@Row }
        Box {
            SmallButton(state.headset) { open = true }
            DropdownMenu(open, { open = false }) {
                DropdownMenuItem({ Text("Automatic") }, { open = false; intercom.setHeadset(null) })
                state.headsets.forEach { DropdownMenuItem({ Text(it) }, { open = false; intercom.setHeadset(it) }) }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RidersPanel(state: UiState, intercom: Intercom, confirm: (Confirm) -> Unit) {
    Panel("Riders  ${state.riders.size} / 6") {
        state.riders.forEach { r ->
            Column(Modifier.fillMaxWidth()) {
                Row(Modifier.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Column(Modifier.weight(1f)) {
                        Text(r.name + if (r.isMe) " (you)" else "", fontSize = 18.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(listOfNotNull(if (r.live) "● Live" else "○ Standby", "Host".takeIf { r.isHost }).joinToString("  ·  "), color = if (r.live) GreenText else Muted)
                    }
                    if (state.isHost && !r.isMe) SmallButton("Remove") {
                        confirm(Confirm("Remove ${r.name}?", "They can't come back with their current seat. Lock the room to keep them out.", "Remove") { intercom.kick(r) })
                    }
                }
                if (!r.isMe) Level("Music from ${r.name}", r.musicLevel, 1f) { intercom.setRiderMusic(r, it) }
            }
        }
        if (state.isHost) FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            SmallButton(if (state.locked) "Unlock room" else "Lock room") { intercom.setLocked(!state.locked) }
            SmallButton("End for all") {
                confirm(Confirm("End the room for everyone?", "All ${state.riders.size} riders go back to the start screen.", "End room") { intercom.endRoom() })
            }
        }
    }
}

@Composable
private fun SpeedPanel() {
    val context = LocalContext.current
    var allowed by remember { mutableStateOf(context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { allowed = it[Manifest.permission.ACCESS_FINE_LOCATION] == true }
    Panel("Speed") {
        if (!allowed) {
            BigButton("Show my speed", filled = false) { ask.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)) }
            return@Panel
        }
        val speed = gpsSpeed()
        Text(speed?.toString() ?: "–", Modifier.fillMaxWidth(), fontSize = 88.sp, fontWeight = FontWeight.ExtraBold, textAlign = TextAlign.Center)
        Text(if (speed == null) "Waiting for GPS…" else "KM/H", Modifier.fillMaxWidth(), color = Muted, textAlign = TextAlign.Center)
    }
}

/** KM/H while this is on screen, or null without a recent reading. */
@SuppressLint("MissingPermission") // only shown once allowed
@Composable
private fun gpsSpeed(): Int? {
    val context = LocalContext.current
    var speed by remember { mutableStateOf<Int?>(null) }
    var readings by remember { mutableStateOf(0) }
    DisposableEffect(Unit) {
        val gps = context.getSystemService(LocationManager::class.java)
        val listener = object : LocationListener {
            override fun onLocationChanged(l: android.location.Location) {
                speed = if (l.hasSpeed()) (l.speed * 3.6f).roundToInt() else null
                readings++
            }
            override fun onProviderDisabled(provider: String) { speed = null }
            override fun onProviderEnabled(provider: String) = Unit
            @Deprecated("Android 9 and older crash without it")
            override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit
        }
        runCatching { gps.requestLocationUpdates(LocationManager.GPS_PROVIDER, 500, 0f, listener) } // no GPS chip: stays empty
        onDispose { gps.removeUpdates(listener) }
    }
    LaunchedEffect(readings) { delay(5000); speed = null } // in a tunnel: no old number
    return speed
}

@Composable
private fun MusicPanel(state: UiState, intercom: Intercom) {
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { intercom.loadMusic(it) }
    Panel("Your music") {
        Text("Plays here and, while you're live, to the room.", color = Muted)
        BigButton("Choose songs", filled = false) { pick.launch(arrayOf("audio/*")) }
        val m = state.music
        if (m.tracks > 0) {
            Text(m.title ?: "", fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            var position by remember { mutableStateOf(0f) }
            var dragging by remember { mutableStateOf(false) }
            LaunchedEffect(Unit) {
                while (true) {
                    val d = intercom.music.duration
                    if (!dragging) position = if (d > 0) intercom.music.position / d.toFloat() else 0f
                    delay(500)
                }
            }
            Slider(
                position.coerceIn(0f, 1f), { dragging = true; position = it }, Modifier.semantics { contentDescription = "Position in the song" },
                onValueChangeFinished = { intercom.music.seekTo((position * intercom.music.duration).toLong()); dragging = false },
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                BigButton("Back", Modifier.weight(1f), filled = false) { intercom.music.previous() }
                BigButton(if (m.playing) "Pause" else "Play", Modifier.weight(1f)) { intercom.music.playPause() }
                BigButton("Next", Modifier.weight(1f), filled = false) { intercom.music.next() }
            }
            Level("Your music level", state.musicVolume, 1f, intercom::setMusicVolume)
        }
        Row(
            Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable { intercom.setDuck(!state.duck) },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Lower music while someone talks", Modifier.weight(1f))
            Switch(state.duck, intercom::setDuck)
        }
        if (state.duck) Level("Lower it to", state.duckLevel, 1f, intercom::setDuckLevel)
    }
}

@Composable
private fun InviteDialog(state: UiState, close: () -> Unit) {
    val context = LocalContext.current
    val qr = remember(state.inviteLink) { qrCode(state.inviteLink) }
    AlertDialog(
        onDismissRequest = close,
        title = { Text("Invite riders") },
        text = {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Image(qr.asImageBitmap(), "QR code to join room ${state.room}", Modifier.size(240.dp), filterQuality = FilterQuality.None)
                Text("Scan with any phone camera, or share the link.", textAlign = TextAlign.Center)
            }
        },
        confirmButton = {
            Button({
                val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, state.inviteLink)
                context.startActivity(Intent.createChooser(send, "Share invite"))
            }) { Text("Share link") }
        },
        dismissButton = { TextButton(close) { Text("Done") } },
    )
}

private fun qrCode(text: String): Bitmap {
    val m = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0)
    val dots = IntArray(m.width * m.height) { if (m.get(it % m.width, it / m.width)) android.graphics.Color.BLACK else android.graphics.Color.WHITE }
    return Bitmap.createBitmap(dots, m.width, m.height, Bitmap.Config.ARGB_8888)
}

// ---------- Building blocks: large targets for gloves ----------

@Composable
private fun Panel(title: String? = null, content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier.widthIn(max = 640.dp).fillMaxWidth().background(MaterialTheme.colorScheme.surface, RoundedCornerShape(16.dp)).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (title != null) Text(title, Modifier.semantics { heading() }, fontSize = 18.sp, fontWeight = FontWeight.Bold)
        content()
    }
}

@Composable
private fun BigButton(text: String, modifier: Modifier = Modifier, enabled: Boolean = true, filled: Boolean = true, onClick: () -> Unit) {
    val m = modifier.fillMaxWidth().heightIn(min = 60.dp)
    val shape = RoundedCornerShape(14.dp)
    if (filled) Button(onClick, m, enabled, shape) { Text(text, fontSize = 18.sp, fontWeight = FontWeight.Bold, maxLines = 1) }
    else OutlinedButton(onClick, m, enabled, shape, lightText()) { Text(text, fontSize = 18.sp, fontWeight = FontWeight.Bold, maxLines = 1) }
}

/** The default grey looks switched off in sunlight. */
@Composable
private fun lightText() = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.onSurface)

@Composable
private fun SmallButton(text: String, onClick: () -> Unit) {
    OutlinedButton(onClick, Modifier.heightIn(min = 48.dp), shape = RoundedCornerShape(12.dp), colors = lightText()) { Text(text, maxLines = 1, overflow = TextOverflow.Ellipsis) }
}

@Composable
private fun Level(label: String, value: Float, max: Float, onChange: (Float) -> Unit) {
    Column {
        Row {
            Text(label, Modifier.weight(1f), color = Muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text("${(value * 100).roundToInt()}%")
        }
        Slider(value, onChange, Modifier.semantics { contentDescription = label }, valueRange = 0f..max)
    }
}
