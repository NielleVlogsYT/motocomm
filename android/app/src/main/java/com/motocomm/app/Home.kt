package com.motocomm.app

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import android.view.TextureView
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import kotlin.math.min

private enum class Screen { WELCOME, SIGN_UP, LOG_IN, GUEST, CONNECT, HOTSPOT, ROUTER, MOBILE, PROFILE }

/** Everything before a room: welcome, account, choice of connection, create or join. */
@Composable
internal fun Home(state: UiState, intercom: Intercom, link: Invite?) {
    val linkCode = link?.room ?: ""
    val home = if (state.account != null || state.guest) Screen.CONNECT else Screen.WELCOME
    var screen by rememberSaveable { mutableStateOf(home) }
    val internet = rememberInternet()

    fun go(to: Screen) { intercom.clearMessage(); screen = to }
    // Logged in or out: on to the next screen. A scanned or tapped invite goes straight to its code.
    LaunchedEffect(state.account?.uid) {
        if (state.account != null && screen in listOf(Screen.WELCOME, Screen.SIGN_UP, Screen.LOG_IN, Screen.GUEST)) go(Screen.CONNECT)
        if (state.account == null && !state.guest && screen !in listOf(Screen.SIGN_UP, Screen.LOG_IN, Screen.GUEST)) screen = Screen.WELCOME
    }
    LaunchedEffect(linkCode, home) {
        if (home == Screen.CONNECT && linkCode.isNotEmpty()) screen = if (linkCode.length == 6) Screen.MOBILE else Screen.HOTSPOT
    }
    BackHandler(screen != home) { go(home) }

    val film = screen == Screen.WELCOME || screen == Screen.CONNECT
    Box(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()), contentAlignment = Alignment.TopCenter) {
        if (film) NightRide(Modifier.widthIn(max = 640.dp).fillMaxWidth().aspectRatio(0.75f))
        Column(
            Modifier.widthIn(max = 640.dp).fillMaxWidth().statusBarsPadding().navigationBarsPadding().padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) { if (screen != home) SmallButton("Back") { go(home) } }
                Row(Modifier.semantics(mergeDescendants = true) { heading() }) {
                    Text("Moto", fontSize = 30.sp, fontWeight = FontWeight.ExtraBold)
                    Text("Comm", fontSize = 30.sp, fontWeight = FontWeight.ExtraBold, color = GreenText)
                }
                Box(Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
                    val me = state.account
                    if (me != null && screen != Screen.PROFILE) Avatar(
                        me.name, me.photo, 48.dp,
                        Modifier.clip(CircleShape).clickable(role = Role.Button) { go(Screen.PROFILE) }.semantics { contentDescription = "Your profile" },
                    )
                }
            }
            if (film) Box(Modifier.fillMaxWidth().aspectRatio(if (screen == Screen.WELCOME) 1.15f else 2f))
            when (screen) {
                Screen.WELCOME -> Welcome(state, intercom, internet, ::go)
                Screen.SIGN_UP, Screen.LOG_IN -> LogIn(state, intercom, screen == Screen.SIGN_UP) { go(if (screen == Screen.SIGN_UP) Screen.LOG_IN else Screen.SIGN_UP) }
                Screen.GUEST -> Guest(state, intercom) { intercom.rideAsGuest(); go(Screen.CONNECT) }
                Screen.CONNECT -> Connect(state, intercom, ::go)
                Screen.PROFILE -> state.account?.let { Profile(it, state, intercom) { go(Screen.CONNECT) } }
                else -> CreateOrJoin(screen, state, intercom, linkCode, link?.server?.takeIf { it.isNotEmpty() })
            }
            state.message?.let {
                Text(
                    it, Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite }, textAlign = TextAlign.Center,
                    color = if (state.busy) Muted else MaterialTheme.colorScheme.error,
                )
            }
            if (state.busy) Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { SmallButton("Cancel") { intercom.cancelEnter() } }
        }
    }
}

@Composable
private fun Title(text: String) = Text(text, Modifier.semantics { heading() }, fontSize = 34.sp, lineHeight = 39.sp, fontWeight = FontWeight.ExtraBold)

@Composable
private fun Welcome(state: UiState, intercom: Intercom, internet: Boolean, go: (Screen) -> Unit) {
    Title("Ride together.\nTalk the whole way.")
    Text("Clear group voice for up to 6 riders, helmet to helmet, with shared music.", color = Color(0xFFD3DBE3))
    if (intercom.accounts.available) {
        BigButton("Create account") { go(Screen.SIGN_UP) }
        BigButton("Log in", filled = false) { go(Screen.LOG_IN) }
    }
    // An account needs internet to make, and a ride may start without any.
    if (!internet || !intercom.accounts.available) {
        if (intercom.accounts.available) Text("No internet right now. You can still ride on a hotspot or router.", color = Muted)
        BigButton("Continue as guest", filled = !intercom.accounts.available) { go(Screen.GUEST) }
    }
}

@Composable
private fun Guest(state: UiState, intercom: Intercom, done: () -> Unit) {
    Panel("What should riders call you?") {
        Field(state.name, { intercom.setName(it) }, "Your name", KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Done)) { if (state.name.isNotBlank()) done() }
        BigButton("Continue", enabled = state.name.isNotBlank()) { done() }
    }
}

@Composable
private fun LogIn(state: UiState, intercom: Intercom, signUp: Boolean, switch: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var name by rememberSaveable { mutableStateOf("") }
    var bike by rememberSaveable { mutableStateOf("") }
    var email by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var problem by remember { mutableStateOf<String?>(null) }
    val ready = !state.busy && email.isNotBlank() && password.isNotEmpty() && (!signUp || name.isNotBlank())
    fun send() { if (ready) { problem = null; if (signUp) intercom.signUp(email.trim(), password, name.trim(), bike.trim()) else intercom.logIn(email.trim(), password) } }

    Panel(if (signUp) "Create your account" else "Welcome back") {
        if (BuildConfig.GOOGLE_CLIENT.isNotEmpty()) {
            BigButton("Continue with Google", enabled = !state.busy, filled = false) {
                problem = null
                scope.launch {
                    try { googleLogin(context)?.let(intercom::google) } catch (e: GetCredentialException) { problem = "Google login didn't work (${e.type.substringAfterLast('.')}). Use your email instead." }
                }
            }
            Text("or with your email", Modifier.fillMaxWidth(), color = Muted, textAlign = TextAlign.Center)
        }
        if (signUp) {
            Field(name, { name = it.take(24) }, "Your name", KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Next))
            Field(bike, { bike = it.take(40) }, "Motorcycle (optional)", KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Next))
        }
        Field(email, { email = it }, "Email", KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next))
        Field(password, { password = it }, "Password", KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done), secret = true) { send() }
        BigButton(if (signUp) "Create account" else "Log in", enabled = ready) { send() }
        problem?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        if (!signUp) TextButton({ intercom.resetPassword(email.trim()) }, Modifier.fillMaxWidth(), enabled = email.isNotBlank() && !state.busy) { Text("Forgot password?") }
        TextButton(switch, Modifier.fillMaxWidth(), enabled = !state.busy) { Text(if (signUp) "I already have an account" else "Create an account") }
    }
}

/** Android's own account chooser; null if the rider closed it. */
private suspend fun googleLogin(context: Context): String? = try {
    val request = GetCredentialRequest.Builder().addCredentialOption(GetSignInWithGoogleOption.Builder(BuildConfig.GOOGLE_CLIENT).build()).build()
    val result = CredentialManager.create(context).getCredential(context as Activity, request)
    GoogleIdTokenCredential.createFrom(result.credential.data).idToken
} catch (_: GetCredentialCancellationException) {
    null
}

@Composable
private fun Connect(state: UiState, intercom: Intercom, go: (Screen) -> Unit) {
    Title(state.account?.let { "Welcome back, ${it.name}" } ?: "Welcome, ${state.name}")
    Text("How are you connecting?", color = Color(0xFFD3DBE3))
    Choice("Hotspot", "One phone shares its connection. No internet needed") { go(Screen.HOTSPOT) }
    Choice("Router", "Everyone is on the same Wi-Fi. No internet needed") { go(Screen.ROUTER) }
    Choice("Mobile data", "Stay connected at any distance") {
        intercom.wakeServer()
        go(Screen.MOBILE)
    }
    if (state.account == null && intercom.accounts.available) BigButton("Log in", filled = false) { go(Screen.LOG_IN) }
}

@Composable
private fun Choice(title: String, text: String, onClick: () -> Unit) {
    Column(
        Modifier.fillMaxWidth().heightIn(min = 76.dp).clip(RoundedCornerShape(16.dp)).background(Color(0xEB141C19))
            .border(1.dp, Color(0xFF3A4450), RoundedCornerShape(16.dp)).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 18.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Text(title, fontSize = 20.sp, fontWeight = FontWeight.ExtraBold)
        Text(text, color = Muted)
    }
}

@Composable
private fun CreateOrJoin(via: Screen, state: UiState, intercom: Intercom, linkCode: String, linkServer: String?) {
    val context = LocalContext.current
    var code by rememberSaveable(linkCode) { mutableStateOf(linkCode) }
    fun join() { if (code.length >= 4 && !state.busy) intercom.join(code, linkServer?.takeIf { code == linkCode }) }

    val (hint, settings) = when (via) {
        Screen.HOTSPOT -> "Turn on the hotspot on one phone, and connect the others to it. MotoComm finds the room by its code." to "android.settings.TETHER_SETTINGS"
        Screen.ROUTER -> "Connect every phone to the same router. MotoComm finds the room by its code." to Settings.ACTION_WIFI_SETTINGS
        else -> "Works anywhere with a signal, however far apart you ride." to null
    }
    Text(hint, color = Muted)
    if (settings != null) SmallButton(if (via == Screen.HOTSPOT) "Hotspot settings" else "Wi-Fi settings") {
        runCatching { context.startActivity(Intent(settings)) }.onFailure { context.startActivity(Intent(Settings.ACTION_WIRELESS_SETTINGS)) }
    }
    Panel("Join a room") {
        OutlinedTextField(
            code, { code = cleanCode(it); intercom.clearMessage() }, Modifier.fillMaxWidth(), label = { Text("Room code") }, singleLine = true, enabled = !state.busy,
            textStyle = MaterialTheme.typography.headlineMedium.copy(fontWeight = FontWeight.ExtraBold, textAlign = TextAlign.Center, letterSpacing = 6.sp),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, autoCorrectEnabled = false, imeAction = ImeAction.Go),
            keyboardActions = KeyboardActions(onGo = { join() }),
        )
        BigButton("Join room", enabled = code.length >= 4 && !state.busy) { join() }
    }
    Panel("Start a room") {
        Text(if (via == Screen.MOBILE) "You get a code to share with your riders." else "The room runs on this phone. Keep it with the group: when you leave, the room ends.", color = Muted)
        BigButton("Create room", enabled = !state.busy, filled = false) { intercom.create(onThisPhone = via != Screen.MOBILE) }
    }
}

@Composable
private fun Profile(me: Account, state: UiState, intercom: Intercom, done: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var name by rememberSaveable { mutableStateOf(me.name) }
    var bike by rememberSaveable { mutableStateOf(me.bike) }
    var photo by rememberSaveable { mutableStateOf(me.photo) }
    var problem by remember { mutableStateOf<String?>(null) }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) scope.launch {
            val small = withContext(Dispatchers.IO) { runCatching { shrinkPhoto(context, uri) }.getOrNull() }
            problem = if (small == null) "That photo can't be used. Try another one." else null
            if (small != null) photo = small
        }
    }
    Panel("Your profile") {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            Avatar(name, photo, 88.dp)
            SmallButton("Choose photo") { pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
        }
        problem?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        Field(name, { name = it.take(24) }, "Your name", KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Next))
        Field(bike, { bike = it.take(40) }, "Motorcycle", KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Done))
        Text("Email: ${me.email}", color = Muted)
        BigButton("Save", enabled = !state.busy && name.isNotBlank()) { intercom.saveProfile(name.trim(), bike.trim(), photo, done) }
        TextButton({ intercom.logOut() }, Modifier.fillMaxWidth(), enabled = !state.busy) { Text("Log out") }
    }
}

@Composable
private fun Field(value: String, onChange: (String) -> Unit, label: String, options: KeyboardOptions, secret: Boolean = false, onDone: (() -> Unit)? = null) {
    OutlinedTextField(
        value, onChange, Modifier.fillMaxWidth(), label = { Text(label) }, singleLine = true, keyboardOptions = options,
        visualTransformation = if (secret) PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
        keyboardActions = if (onDone != null) KeyboardActions(onDone = { onDone() }) else KeyboardActions.Default,
    )
}

// ---------- Photos ----------

/** Photo, or the first letter of the name. */
@Composable
internal fun Avatar(name: String, photo: String, size: Dp, modifier: Modifier = Modifier) {
    // Photos come from other riders' phones: anything that isn't a small picture is ignored.
    val picture = remember(photo) {
        runCatching { Base64.decode(photo.take(30000).substringAfter("base64,"), Base64.DEFAULT).let { BitmapFactory.decodeByteArray(it, 0, it.size) } }.getOrNull()?.asImageBitmap()
    }
    Box(modifier.size(size).clip(CircleShape).background(Color(0xFF10301D)).border(1.dp, Color(0xFF1DB954), CircleShape), contentAlignment = Alignment.Center) {
        if (picture != null) Image(picture, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        else Text(name.trim().take(1).uppercase(), Modifier.clearAndSetSemantics { }, color = GreenText, fontSize = (size.value * 0.42f).sp, fontWeight = FontWeight.ExtraBold)
    }
}

/** A square JPEG small enough to send along to every rider. */
private fun shrinkPhoto(context: Context, uri: Uri): String {
    val full = if (Build.VERSION.SDK_INT >= 28) ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.contentResolver, uri)) { d, info, _ ->
        d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        d.setTargetSampleSize(maxOf(1, min(info.size.width, info.size.height) / 512))
    } else @Suppress("DEPRECATION") MediaStore.Images.Media.getBitmap(context.contentResolver, uri) // shortcut: may come out sideways on Android 8, read the EXIF tag if riders notice
    val side = min(full.width, full.height)
    val square = Bitmap.createBitmap(full, (full.width - side) / 2, (full.height - side) / 2, side, side)
    val small = Bitmap.createScaledBitmap(square, 256, 256, true)
    for (quality in 85 downTo 10 step 15) {
        val jpeg = ByteArrayOutputStream().also { small.compress(Bitmap.CompressFormat.JPEG, quality, it) }.toByteArray()
        val text = "data:image/jpeg;base64," + Base64.encodeToString(jpeg, Base64.NO_WRAP)
        if (text.length <= 30000) return text
    }
    error("too large")
}

// ---------- The night ride ----------

/** The film behind the welcome. Just its picture for riders who switched animations off. */
@Composable
private fun NightRide(modifier: Modifier) {
    val context = LocalContext.current
    val still = remember { Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f }
    val poster = remember { context.assets.open("night-ride.jpg").use { BitmapFactory.decodeStream(it) }.asImageBitmap() }
    var showing by remember { mutableStateOf(false) }
    Box(modifier.clearAndSetSemantics { }) {
        if (!still) {
            val player = remember {
                ExoPlayer.Builder(context).build().apply {
                    setMediaItem(MediaItem.fromUri("asset:///night-ride.mp4"))
                    repeatMode = Player.REPEAT_MODE_ONE
                    volume = 0f
                    addListener(object : Player.Listener { override fun onRenderedFirstFrame() { showing = true } })
                    prepare()
                }
            }
            LifecycleStartEffect(player) {
                player.play()
                onStopOrDispose { player.pause() }
            }
            DisposableEffect(player) { onDispose { player.release() } }
            AndroidView({ TextureView(it).also(player::setVideoTextureView) }, Modifier.fillMaxSize())
        }
        Image(poster, null, Modifier.fillMaxSize().alpha(if (showing) 0f else 1f), contentScale = ContentScale.Crop)
        val page = MaterialTheme.colorScheme.background
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0f to page.copy(alpha = 0.35f), 0.2f to Color.Transparent, 0.55f to Color.Transparent, 1f to page)))
    }
}

/** Follows the phone's connection while the screen is open. */
@Composable
private fun rememberInternet(): Boolean {
    val context = LocalContext.current
    var internet by remember { mutableStateOf(hasInternet(context)) }
    DisposableEffect(Unit) {
        val cm = context.getSystemService(ConnectivityManager::class.java)
        val watch = object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(network: Network, now: android.net.NetworkCapabilities) { internet = hasInternet(context) }
            override fun onLost(network: Network) { internet = hasInternet(context) }
        }
        cm.registerDefaultNetworkCallback(watch)
        onDispose { cm.unregisterNetworkCallback(watch) }
    }
    return internet
}
