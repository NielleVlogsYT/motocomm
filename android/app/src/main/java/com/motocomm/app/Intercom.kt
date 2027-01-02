package com.motocomm.app

import android.annotation.SuppressLint
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import io.socket.client.Ack
import io.socket.client.AckWithTimeout
import io.socket.client.IO
import io.socket.client.Socket
import io.socket.emitter.Emitter
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.AudioTrack
import org.webrtc.AudioTrackSink
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnection.PeerConnectionState
import org.webrtc.PeerConnection.SignalingState
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.audio.JavaAudioDeviceModule
import java.net.URI
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.UUID
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import kotlin.math.sqrt

/** How my voice reaches a rider. */
enum class Link { CONNECTING, DIRECT, SERVER }

data class Rider(val id: String, val name: String, val bike: String, val photo: String, val live: Boolean, val isHost: Boolean, val isMe: Boolean, val link: Link, val musicLevel: Float)

data class UiState(
    val server: String = "",
    val name: String = "", // for guests; an account has its own
    val guest: Boolean = false, // chose to ride without an account, until the app closes
    val account: Account? = null,
    val hosting: Boolean = false, // the room runs on this phone
    val busy: Boolean = false,
    val message: String? = null,
    val room: String? = null,
    val riders: List<Rider> = emptyList(),
    val isHost: Boolean = false,
    val locked: Boolean = false,
    val live: Boolean = false,
    val muted: Boolean = false,
    val connected: Boolean = false,
    val micLevel: Float = 1f,
    val musicVolume: Float = 1f,
    val duck: Boolean = true,
    val duckLevel: Float = 0.25f,
    val headsets: List<String> = emptyList(),
    val headset: String = "",
    val headsetChoice: String? = null,
    val music: MusicState = MusicState(),
) {
    val inviteLink get() = "$server/?room=$room"
}

/**
 * The room, the connection to the server and the voice calls to every rider.
 * Speaks the same protocol as index.html, so both can share a room. Everything
 * runs on the main thread except the audio callbacks.
 */
class Intercom(private val app: Context) {
    private class Member(val name: String, val bike: String, val photo: String, var online: Boolean, var isHost: Boolean)

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val prefs = app.getSharedPreferences("motocomm", Context.MODE_PRIVATE)
    private val _state = MutableStateFlow(
        UiState(
            name = prefs.getString("name", "")!!,
            duck = prefs.getBoolean("duck", true),
            duckLevel = prefs.getFloat("duckLevel", 0.25f),
            headsetChoice = prefs.getString("headset", null),
        ),
    )
    val state: StateFlow<UiState> = _state.asStateFlow()
    val accounts = Accounts(prefs).also { a -> update { copy(account = a.saved) } }
    private val host = Host(app, scope) { if (state.value.hosting) teardown("The room stopped on this phone. Create a new one.") }

    /** Address of the online server. The device test uses its own. */
    var onlineServer = BuildConfig.SERVER

    private var socket: Socket? = null
    private var myId = ""
    private var token: String? = null
    private val members = LinkedHashMap<String, Member>()
    private val peers = HashMap<String, Peer>()
    private val viaServer = HashSet<String>() // riders I send my voice to through the server
    private var iceServers = emptyList<PeerConnection.IceServer>()

    // ---------- Sound ----------

    @Volatile private var lastVoiceAt = 0L
    @Volatile private var micGain = 0f
    @Volatile private var voiceTo: JSONArray? = null // read by the microphone thread
    @Volatile private var musicTo: JSONArray? = null // read by the music thread
    @Volatile private var musicVolume = 1f
    private var duckGain = 1f
    private val pcm = PcmOutput { lastVoiceAt = now() }
    private val routes = AudioRoutes(app) { names, current -> update { copy(headsets = names, headset = current) } }
    private val voiceChunks = PcmChunker("voice", 24000) { send(it, voiceTo) }
    private var musicChunks: PcmChunker? = null
    val music by lazy {
        Music(app, { x, rate -> musicChunks?.add(x * musicVolume, rate) }, { update { copy(music = it) } }, { musicChunks?.stop() })
    }

    private val audioDevice by lazy {
        JavaAudioDeviceModule.builder(app)
            .setAudioBufferCallback { buffer, _, channels, rate, bytes, time -> onMic(buffer, channels, rate, bytes); time }
            .createAudioDeviceModule()
    }
    private val factory by lazy {
        PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(app).createInitializationOptions())
        PeerConnectionFactory.builder().setAudioDeviceModule(audioDevice).createPeerConnectionFactory()
    }
    private val voiceStream = UUID.randomUUID().toString()
    private val voiceTrack by lazy { factory.createAudioTrack("voice", factory.createAudioSource(MediaConstraints())) }

    /** Applies my microphone level in place, so calls and the server route send the same sound. */
    private fun onMic(buffer: ByteBuffer, channels: Int, rate: Int, bytes: Int) {
        val pcm = buffer.duplicate().order(ByteOrder.nativeOrder())
        val gain = micGain
        val fallback = voiceTo != null
        var sum = 0f
        for (i in 0 until bytes / 2) {
            val heard = if (BuildConfig.DEBUG && testBeeps) testBeep(i / channels, rate) else pcm.getShort(i * 2) / 32768f
            val x = (heard * gain).coerceIn(-1f, 1f)
            pcm.putShort(i * 2, (x * 32767).toInt().toShort())
            sum += x * x
            if (fallback && i % channels == 0) voiceChunks.add(x, rate)
        }
        if (sqrt(sum / (bytes / 2)) > SPEECH_LEVEL) lastVoiceAt = now()
        if (now() / 1000 != micLog) { micLog = now() / 1000; android.util.Log.i("motocomm", "mic gain $gain beeps $testBeeps sum $sum bytes $bytes rate $rate fallback $fallback") } // TEMPORARY
    }
    private var micLog = 0L // TEMPORARY

    /** An emulator's microphone is silent, so the device test speaks in beeps instead. */
    @Volatile var testBeeps = false
    private fun testBeep(frame: Int, rate: Int) =
        if (now() % 500 < 200) 0.3f * sin(2 * PI * 400 * frame / rate).toFloat() else 0f

    private fun applyMicGain() { micGain = state.value.run { if (live && !muted) micLevel else 0f } }

    /** Music yields while anyone talks; [snap] skips the smooth change. */
    private fun duckMusic(snap: Boolean = false) {
        val s = state.value
        val target = if (s.duck && now() - lastVoiceAt < 1500) s.duckLevel else 1f
        if (abs(target - duckGain) < 0.01f && !snap) return
        duckGain = if (snap) target else duckGain + (target - duckGain) * 0.6f
        if (s.music.tracks > 0) music.volume = musicVolume * duckGain
        for (id in members.keys) applyMusicGain(id)
    }

    private fun applyMusicGain(id: String) {
        val gain = musicLevel(members[id]?.name) * duckGain
        peers[id]?.setMusicGain(gain)
        pcm.setMusicGain(id, gain)
    }

    private fun musicLevel(name: String?) = prefs.getFloat("music:$name", 1f)

    // ---------- Settings ----------

    fun setName(text: String) { prefs.edit().putString("name", text.take(24)).apply(); update { copy(name = text.take(24), message = null) } }
    fun rideAsGuest() = update { copy(guest = true) }
    fun clearMessage() = update { copy(message = null) }
    fun setMicLevel(v: Float) { update { copy(micLevel = v) }; applyMicGain() }
    fun setMusicVolume(v: Float) { musicVolume = v; update { copy(musicVolume = v) }; duckMusic(snap = true) }
    fun setDuck(on: Boolean) { prefs.edit().putBoolean("duck", on).apply(); update { copy(duck = on) } }
    fun setDuckLevel(v: Float) { prefs.edit().putFloat("duckLevel", v).apply(); update { copy(duckLevel = v) } }
    fun setHeadset(name: String?) {
        prefs.edit().putString("headset", name).apply()
        update { copy(headsetChoice = name) }
        routes.choice = name
    }
    fun setRiderMusic(rider: Rider, v: Float) {
        prefs.edit().putFloat("music:${rider.name}", v).apply()
        members.forEach { (id, m) -> if (m.name == rider.name) applyMusicGain(id) }
        render()
    }

    // ---------- Account ----------

    fun signUp(email: String, password: String, name: String, bike: String) = account("Creating your account…") { accounts.signUp(email, password, name, bike) }
    fun logIn(email: String, password: String) = account("Logging in…") { accounts.logIn(email, password) }
    fun google(credential: String) = account("Logging in…") { accounts.google(credential) }
    fun saveProfile(name: String, bike: String, photo: String, done: () -> Unit) = account("Saving…") { accounts.save(name, bike, photo); done() }
    fun resetPassword(email: String) = account("Sending…") {
        accounts.resetPassword(email)
        update { copy(message = "If that email has an account, a link to set a new password is on its way.") }
    }
    fun logOut() { accounts.logOut(); update { copy(account = null, message = null) } }

    private fun account(text: String, work: suspend () -> Unit) {
        if (state.value.busy) return
        update { copy(busy = true, message = text) }
        entering = scope.launch {
            val problem = try { work(); null } catch (e: CancellationException) { throw e } catch (e: Exception) { e.message ?: "$e" }
            update { copy(busy = false, account = accounts.saved, message = problem ?: message.takeIf { it != text }) }
        }
    }

    /** What the other riders see of me. */
    private fun JSONObject.putProfile(): JSONObject {
        val me = state.value.account ?: return put("name", state.value.name)
        return put("name", me.name).put("bike", me.bike).put("photo", me.photo)
    }

    /** The online server only lets riders with an account in. Hotspot rooms have no internet to check one. */
    private suspend fun proveLogin() {
        if (isLocalNetwork(URI(state.value.server).host) && accounts.testServer == null || state.value.account == null) return
        try {
            ask("account", JSONObject().put("idToken", accounts.token()))
        } catch (e: LoggedOut) {
            update { copy(account = null) }
            throw e
        }
    }

    // ---------- Joining and leaving ----------

    /** Free web hosts sleep: wakes ours while the rider is still choosing. */
    fun wakeServer() {
        val server = onlineServer.ifEmpty { return }
        scope.launch(Dispatchers.IO) { runCatching { httpClient(URI(server).host).newCall(okhttp3.Request.Builder().url("$server/config.json").build()).execute().close() } }
    }

    fun create(onThisPhone: Boolean) = enter("room:create", JSONObject()) {
        if (!onThisPhone) return@enter online()
        update { copy(message = "Starting the room on this phone…") }
        host.start().also { update { copy(hosting = true) } }
    }

    /** Online rooms have 6 characters, rooms on a hotspot or router 4. [server] comes from a scanned code. */
    fun join(code: String, server: String? = null) = enter("room:join", JSONObject().put("code", code)) {
        when (code.length) {
            6 -> online()
            4 -> {
                update { copy(message = "Looking for room $code…") }
                findRoom(app, code) ?: server ?: throw Problem("Room $code isn't on this network. Connect to the host's hotspot or router, and check the code.")
            }
            else -> throw Problem("Room codes have 4 or 6 characters. Check the code with the host.")
        }
    }

    private fun online(): String {
        if (onlineServer.isEmpty()) throw Problem("Rooms over mobile data aren't set up yet. Use a hotspot or router.")
        if (accounts.available && state.value.account == null) throw Problem("Log in to ride over mobile data.")
        return onlineServer
    }

    private fun enter(event: String, request: JSONObject, find: suspend () -> String) {
        val s = state.value
        if (s.busy || s.room != null) return
        update { copy(busy = true, message = null) }
        entering = scope.launch {
            val problem = try {
                val server = find()
                update { copy(server = server, message = null) }
                connect(server)
                // A sleeping free web host needs up to a minute to wake up.
                val started = now()
                val patience = if (isLocalNetwork(URI(server).host)) 10_000 else 75_000
                while (socket?.connected() != true && now() - started < patience) {
                    if (patience > 10_000 && now() - started > 6000) update { copy(message = "Waiting for the server to wake up…") }
                    delay(200)
                }
                proveLogin()
                val res = ask(event, request.putProfile())
                when {
                    res == null -> "No answer from the room's server. Check your connection and try again."
                    !res.optBoolean("ok") -> res.optString("reason")
                    else -> { enterRoom(res); null }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                e.message ?: "$e"
            }
            update { copy(busy = false, message = problem) }
            if (problem != null) giveUp()
        }
    }

    private fun giveUp() {
        disconnect() // at worst the server holds an empty seat for two minutes
        if (state.value.hosting) host.stopSoon()
        update { copy(hosting = false) }
    }

    private var entering: Job? = null
    fun cancelEnter() {
        if (!state.value.busy) return
        entering?.cancel()
        giveUp()
        update { copy(busy = false, message = null) }
    }

    /** Back to the room this phone was in when Android or the rider closed the app. */
    fun restore() {
        val saved = prefs.getString("seat", null)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return
        if (state.value.room != null || state.value.busy) return
        if (saved.optBoolean("hosting")) { // the room ran inside the app
            prefs.edit().remove("seat").apply()
            update { copy(message = "The room on this phone ended because the app was closed.") }
            return
        }
        token = saved.getString("token")
        update { copy(server = saved.getString("server"), room = saved.getString("code"), muted = saved.optBoolean("muted")) }
        startRoom()
        connect(state.value.server)
    }

    private fun enterRoom(res: JSONObject) {
        val first = state.value.room == null
        myId = res.getString("selfId")
        if (res.has("rejoinToken")) token = res.getString("rejoinToken")
        setMembers(res.getJSONArray("members"))
        update { copy(room = res.getString("code"), locked = res.optBoolean("locked"), connected = true, message = null) }
        saveSeat()
        if (first) startRoom()
        render()
    }

    private fun saveSeat() {
        val s = state.value
        prefs.edit().putString("seat", JSONObject().put("server", s.server).put("code", s.room).put("token", token).put("muted", s.muted).put("hosting", s.hosting).toString()).apply()
    }

    private fun startRoom() {
        routes.choice = state.value.headsetChoice
        routes.start()
        // On a hotspot bandwidth is free; over mobile data, 22 kHz keeps shared music near 170 MB an hour per listener.
        val online = !isLocalNetwork(URI(state.value.server).host)
        musicChunks = PcmChunker("music", if (online) 22050 else 48000) { send(it, musicTo) }
        runCatching { app.getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(networkChange) }
        IntercomService.sync(app)
        scope.launch {
            var tick = 0
            while (state.value.room != null) {
                duckMusic()
                if (tick % 5 == 0) probe()
                if (++tick % 100 == 0) checkLink()
                delay(100)
            }
        }
    }

    fun leave() {
        socket?.emit(if (state.value.hosting) "host:end" else "room:leave", JSONObject(), Ack { })
        teardown(null)
    }

    private fun teardown(reason: String?) {
        if (state.value.room == null) return
        stopMic()
        peers.keys.toList().forEach { closePeer(it, tell = false) }
        members.clear()
        viaServer.clear()
        pcm.clear()
        if (state.value.music.tracks > 0) music.stop()
        routes.stop()
        runCatching { app.getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(networkChange) }
        token = null
        prefs.edit().remove("seat").apply()
        update { copy(room = null, live = false, muted = false, locked = false, isHost = false, connected = false, riders = emptyList(), message = reason) }
        applyMicGain()
        updateTargets()
        val s = socket
        socket = null
        s?.off()
        scope.launch { delay(300); s?.disconnect() } // lets the goodbye out first
        if (state.value.hosting) host.stopSoon()
        update { copy(hosting = false) }
        IntercomService.sync(app)
    }

    fun setLocked(locked: Boolean) { socket?.emit("host:lock", JSONObject().put("locked", locked), Ack { }) }
    fun kick(rider: Rider) { socket?.emit("host:kick", JSONObject().put("target", rider.id), Ack { }) }
    fun endRoom() { socket?.emit("host:end", JSONObject(), Ack { }) }

    // ---------- Live and mute ----------

    /** Needs the microphone permission. */
    fun goLive() {
        if (state.value.live || state.value.room == null) return
        factory // the recorder belongs to it
        update { copy(live = true) }
        applyMicGain()
        IntercomService.sync(app) // Android only allows the microphone once the service says it uses it
        if (!startMic()) {
            update { copy(live = false, message = "Could not open the microphone. Another app may be using it.") }
            applyMicGain()
            IntercomService.sync(app)
            return
        }
        update { copy(message = null) }
        for (id in members.keys) if (id != myId) getPeer(id).addVoice()
        log("live, Android app on ${Build.MANUFACTURER} ${Build.MODEL}, Android ${Build.VERSION.RELEASE}")
        sendPresence()
    }

    fun goStandby() {
        if (!state.value.live) return
        update { copy(live = false) }
        applyMicGain()
        sendPresence()
        viaServer.clear()
        stopMic()
        peers.keys.toList().forEach { closePeer(it, tell = true) }
        render()
        IntercomService.sync(app)
    }

    fun setMuted(muted: Boolean) {
        update { copy(muted = muted) }
        applyMicGain()
        saveSeat()
        IntercomService.sync(app)
    }

    private var micOpen = false
    private fun startMic(): Boolean { micOpen = audioDevice.requestStartRecording(); return micOpen }
    private fun stopMic() {
        if (micOpen) audioDevice.requestStopRecording()
        micOpen = false
    }

    private fun sendPresence() {
        members[myId]?.online = state.value.live
        socket?.emit("voice:state", JSONObject().put("online", state.value.live))
        render()
    }

    // ---------- Connection to the server ----------

    private fun connect(server: String) {
        disconnect()
        val http = httpClient(URI(server).host)
        val options = IO.Options().apply {
            forceNew = true
            transports = arrayOf("websocket") // always a fresh connection, unlike a reused HTTP one
            webSocketFactory = http
            callFactory = http
            reconnectionDelayMax = 3000
        }
        val s = IO.socket(server, options)
        socket = s
        fun on(event: String, handle: (JSONObject) -> Unit) = s.on(event, Emitter.Listener { args ->
            val data = args.firstOrNull() as? JSONObject ?: JSONObject()
            scope.launch(Dispatchers.Main) { if (socket === s) handle(data) }
        })
        s.onAnyIncoming { lastHeardAt = now() }
        on(Socket.EVENT_CONNECT) { probeSince = 0; rejoin() }
        on(Socket.EVENT_DISCONNECT) { update { copy(connected = false) } }
        s.on("voice:ice-servers") { args ->
            val list = args.firstOrNull() as? JSONArray ?: return@on
            scope.launch(Dispatchers.Main) { if (socket === s) iceServers = parseIceServers(list) }
        }
        on("room:member-joined") {
            val id = it.getString("id")
            members[id] = Member(it.getString("name"), it.optString("bike"), it.optString("photo"), online = false, isHost = false)
            if (state.value.live) getPeer(id).addVoice() // so they hear me while on standby
            render()
        }
        on("room:member-left") {
            val id = it.getString("id")
            members.remove(id)
            closePeer(id, tell = false)
            viaServer.remove(id)
            pcm.remove(id)
            render()
        }
        on("room:member-rejoined") { rekey(it.getString("oldId"), it.getString("id"), it.getString("name"), it.optBoolean("online")) }
        on("room:host-changed") { setMembers(it.getJSONArray("members")); render() }
        on("room:locked") { update { copy(locked = it.optBoolean("locked")) } }
        on("room:ended") { teardown(it.optString("reason", "Room ended.")) }
        on("room:kicked") { teardown(it.optString("reason", "You were removed from the room.")) }
        on("voice:state") { members[it.getString("id")]?.online = it.optBoolean("online"); render() }
        on("voice:signal") { scope.launch { onSignal(it.getString("from"), it.getString("kind"), it.opt("payload")) } }
        s.on("voice:pcm") { args -> // stays off the main thread
            val d = args.firstOrNull() as? JSONObject ?: return@on
            val data = d.opt("data") as? ByteArray ?: return@on
            val from = d.getString("from")
            val kind = d.getString("kind")
            val rate = d.getDouble("rate")
            if (socket !== s || rate !in 8000.0..96000.0 || kind !in listOf("voice", "music")) return@on
            val name = synchronized(names) { names[from] } ?: return@on
            pcm.push(from, kind, rate, d.optBoolean("end"), data, if (kind == "music") musicLevel(name) * duckGain else 1f)
        }
        s.connect()
    }

    private val names = HashMap<String, String>() // copy of the members for the network thread

    private fun disconnect() {
        socket?.off()
        socket?.disconnect()
        socket = null
    }

    /** Sends a request and waits for the answer; null if none comes. */
    private suspend fun ask(event: String, data: JSONObject): JSONObject? = suspendCancellableCoroutine { c ->
        val s = socket
        if (s == null || !s.connected()) { c.resume(null); return@suspendCancellableCoroutine }
        s.emit(event, arrayOf<Any>(data), object : AckWithTimeout(8000) {
            override fun onSuccess(vararg args: Any?) { if (c.isActive) c.resume(args.firstOrNull() as? JSONObject) }
            override fun onTimeout() { if (c.isActive) c.resume(null) }
        })
    }

    /** After a dropped connection the server still holds my seat for two minutes. */
    private fun rejoin() {
        val s = state.value
        val seat = token ?: return
        if (s.room == null) return
        scope.launch {
            suspend fun ask() = ask("room:rejoin", JSONObject().put("code", s.room).put("token", seat).putProfile())
            var res = ask() ?: return@launch // checkLink tries again
            if (res.optBoolean("login")) { // my seat expired, and a new one needs the login again
                runCatching { proveLogin() }
                res = ask() ?: return@launch
            }
            if (state.value.room == null) return@launch
            if (!res.optBoolean("ok")) { teardown(res.optString("reason", "Lost the room.")); return@launch }
            val resumed = res.optBoolean("resumed")
            // Seat expired: the others closed their side and see a new rider, so old calls are useless.
            if (!resumed) peers.keys.toList().forEach { closePeer(it, tell = false) }
            enterRoom(res)
            viaServer.retainAll(members.keys)
            for ((id, p) in peers.toList()) if (id !in members || !p.healthy()) closePeer(id, tell = false)
            for (id in members.keys) {
                if (id == myId || id in peers) continue
                // They may still keep a dead call to me: 'bye' makes them drop it, and call back if live.
                if (resumed) signal(id, "bye", null)
                if (state.value.live) getPeer(id).addVoice()
            }
            sendPresence()
        }
    }

    private fun rekey(oldId: String, id: String, name: String, online: Boolean) {
        val old = members.remove(oldId)
        members[id] = Member(name, old?.bike ?: "", old?.photo ?: "", online, old?.isHost ?: false)
        peers.remove(oldId)?.let { it.id = id; peers[id] = it }
        if (viaServer.remove(oldId)) viaServer.add(id)
        pcm.remove(oldId)
        render()
    }

    private fun setMembers(list: JSONArray) {
        members.clear()
        for (i in 0 until list.length()) {
            val m = list.getJSONObject(i)
            members[m.getString("id")] = Member(m.getString("name"), m.optString("bike"), m.optString("photo"), m.optBoolean("online"), m.optBoolean("isHost"))
        }
    }

    // A phone that changed network can leave a dead connection that looks open for over a minute.
    @Volatile private var lastHeardAt = 0L
    private fun checkLink() {
        val s = socket ?: return
        if (state.value.room == null) return
        if (!s.connected()) { s.connect(); relocate(); return }
        val asked = now()
        s.emit("link:check", arrayOf<Any>(), object : AckWithTimeout(4000) {
            override fun onSuccess(vararg args: Any?) = Unit
            override fun onTimeout() {
                scope.launch(Dispatchers.Main) {
                    if (socket !== s || !s.connected() || lastHeardAt > asked) return@launch // slow is not dead
                    s.disconnect()
                    s.connect()
                }
            }
        })
        if (!state.value.connected) rejoin()
    }

    /** The phone that hosts may have a new address, for example after switching its hotspot off and on. */
    private var searching: Job? = null
    private fun relocate() {
        val s = state.value
        val code = s.room?.takeIf { it.length == 4 } ?: return
        if (searching?.isActive == true) return
        searching = scope.launch {
            val server = findRoom(app, code) ?: return@launch
            if (state.value.room != code || state.value.connected || server == state.value.server) return@launch
            update { copy(server = server) }
            saveSeat()
            connect(server)
        }
    }

    private val networkChange = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) { scope.launch(Dispatchers.Main) { checkLink() } }
    }

    private fun httpClient(host: String): OkHttpClient {
        val b = OkHttpClient.Builder()
        if (isLocalNetwork(host)) {
            b.socketFactory(LocalSockets(app, host))
            acceptHotspotCertificate(b)
        }
        return b.build()
    }

    /**
     * A server on the riders' own hotspot can only have a certificate it made
     * itself. Only for numeric private addresses: same trust as tapping "Proceed
     * anyway" in a browser. Servers on the internet get the normal checks.
     */
    @SuppressLint("CustomX509TrustManager", "TrustAllX509TrustManager", "BadHostnameVerifier")
    private fun acceptHotspotCertificate(b: OkHttpClient.Builder) {
        val trust = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = Unit
            override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) = Unit
            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        }
        val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), SecureRandom()) }
        b.sslSocketFactory(tls.socketFactory, trust).hostnameVerifier { _, _ -> true }
    }

    // ---------- Sound through the server ----------
    // Carries my voice to riders I have no direct link with, and always my music:
    // a call from Android has room for one sound, the microphone.

    @Volatile private var probeSince = 0L // when the unanswered probe left, 0 if none
    private fun probe() {
        if (voiceTo == null && musicTo == null) { probeSince = 0; return }
        if (probeSince != 0L) return
        probeSince = now()
        socket?.emit("link:check", Ack { probeSince = 0 })
    }

    private fun send(chunk: PcmChunk, to: JSONArray?) {
        val s = socket ?: return
        if (to == null || !s.connected()) { probeSince = 0; return }
        // Too slow: skip audio rather than lag, and music long before voice.
        val waiting = probeSince.let { if (it == 0L) 0 else now() - it }
        if (waiting > if (chunk.kind == "music") 700 else 2000) return
        s.emit("voice:pcm", JSONObject().put("to", to).put("kind", chunk.kind).put("rate", chunk.rate).put("end", chunk.end).put("data", chunk.data))
    }

    private fun updateTargets() {
        val live = state.value.live
        voiceTo = if (live && viaServer.isNotEmpty()) JSONArray(viaServer.toList()) else null
        musicTo = if (live && members.size > 1) JSONArray(members.keys.filter { it != myId }) else null
    }

    // ---------- Calls: one per rider, "perfect negotiation" ----------

    private fun getPeer(id: String) = peers[id] ?: Peer(id).also { peers[id] = it; it.watch() }

    private fun closePeer(id: String, tell: Boolean) {
        val p = peers.remove(id) ?: return
        if (tell) signal(id, "bye", null)
        // The voice library crashes when its last call ends while the app itself
        // also keeps the microphone open, so let go of it for that moment.
        val recording = micOpen
        if (recording) stopMic()
        p.close()
        if (recording) startMic()
    }

    private fun signal(to: String, kind: String, payload: Any?) {
        socket?.emit("voice:signal", JSONObject().put("to", to).put("kind", kind).put("payload", payload ?: JSONObject.NULL))
    }

    private fun log(text: String) { socket?.emit("voice:log", text) }

    private suspend fun onSignal(from: String, kind: String, payload: Any?) {
        if (from !in members) return
        try {
            if (kind == "bye") {
                closePeer(from, tell = false)
                if (state.value.live) getPeer(from).addVoice() // call them back so they keep hearing me
                return
            }
            val p = payload as? JSONObject ?: return
            when (kind) {
                "description" -> onDescription(from, SessionDescription(SessionDescription.Type.fromCanonicalForm(p.getString("type")), p.getString("sdp")))
                "candidate" -> getPeer(from).addCandidate(IceCandidate(p.optString("sdpMid"), p.optInt("sdpMLineIndex"), p.getString("candidate")))
                "meta" -> getPeer(from).setStreams(p.optString("voice"), p.optString("music"))
            }
        } catch (e: Exception) {
            log("-> ${members[from]?.name}: $kind failed: ${e.message}")
        }
    }

    private suspend fun onDescription(from: String, remote: SessionDescription) {
        var p = getPeer(from)
        val offer = remote.type == SessionDescription.Type.OFFER
        val collision = offer && (p.makingOffer || p.pc.signalingState() != SignalingState.STABLE)
        p.ignoreOffer = collision && myId <= from
        if (p.ignoreOffer) return
        // We called each other at once and I yield: answer on a fresh connection.
        if (collision && p.pc.connectionState() == PeerConnectionState.NEW) {
            val old = p
            closePeer(from, tell = false)
            p = getPeer(from)
            p.copyStreams(old)
        }
        sdp { p.pc.setRemoteDescription(it, remote) }
        if (p.closed) return
        p.flushCandidates()
        if (!offer) return
        if (state.value.live) p.addVoice()
        sdp { p.pc.setLocalDescription(it) }
        if (!p.closed) p.sendDescription()
    }

    private suspend fun sdp(start: (SdpObserver) -> Unit) = withTimeout(10_000) {
        suspendCancellableCoroutine { c ->
            start(object : SdpObserver {
                override fun onCreateSuccess(d: SessionDescription?) = Unit
                override fun onSetSuccess() { if (c.isActive) c.resume(Unit) }
                override fun onCreateFailure(e: String?) { if (c.isActive) c.resumeWithException(IllegalStateException(e)) }
                override fun onSetFailure(e: String?) { if (c.isActive) c.resumeWithException(IllegalStateException(e)) }
            })
        }
    }

    private inner class Peer(var id: String) : PeerConnection.Observer {
        var makingOffer = false
        var ignoreOffer = false
        var closed = false
        private var hasVoice = false
        private val pending = ArrayList<IceCandidate>()
        private var voiceId: String? = null
        private var musicId: String? = null
        private val tracks = LinkedHashMap<String, AudioTrack>() // stream id -> sound from this rider

        val pc: PeerConnection = factory.createPeerConnection(
            PeerConnection.RTCConfiguration(iceServers).apply {
                sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
                continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
                enableImplicitRollback = true
            },
            this,
        )!!

        fun healthy() = pc.connectionState() == PeerConnectionState.CONNECTED && pc.signalingState() == SignalingState.STABLE

        fun addVoice() {
            if (hasVoice) return
            hasVoice = true
            pc.addTrack(voiceTrack, listOf(voiceStream))
            signal(id, "meta", JSONObject().put("voice", voiceStream).put("music", JSONObject.NULL))
        }

        /** No link after a few seconds: my voice takes the server until the link comes up. */
        fun watch() = scope.launch {
            delay(3000)
            if (closed || pc.connectionState() == PeerConnectionState.CONNECTED || id in viaServer) return@launch
            viaServer.add(id)
            log("-> ${members[id]?.name}: no link, sending voice through the server")
            render()
        }

        fun sendDescription() {
            val d = pc.localDescription ?: return
            val sdp = tuneOpus(d.description, pc.remoteDescription?.description, musicId)
            signal(id, "description", JSONObject().put("type", d.type.canonicalForm()).put("sdp", sdp))
        }

        fun addCandidate(c: IceCandidate) {
            if (pc.remoteDescription == null) pending.add(c) else if (!ignoreOffer) pc.addIceCandidate(c)
        }

        fun flushCandidates() {
            pending.forEach { pc.addIceCandidate(it) }
            pending.clear()
        }

        fun setStreams(voice: String?, music: String?) {
            voiceId = voice
            musicId = music
            setMusicGain(musicLevel(members[id]?.name) * duckGain)
        }

        fun copyStreams(old: Peer) { voiceId = old.voiceId; musicId = old.musicId }

        fun setMusicGain(gain: Float) { tracks[musicId]?.setVolume(gain.toDouble()) }

        fun close() {
            closed = true
            tracks.clear()
            pc.dispose()
        }

        private fun onMain(run: suspend () -> Unit) { scope.launch(Dispatchers.Main) { if (!closed) run() } }

        override fun onRenegotiationNeeded() = onMain {
            try {
                makingOffer = true
                sdp { pc.setLocalDescription(it) }
                if (!closed) sendDescription()
            } catch (e: Exception) {
                log("-> ${members[id]?.name}: setup failed: ${e.message}")
            } finally {
                makingOffer = false
            }
        }

        override fun onIceCandidate(c: IceCandidate) = onMain {
            signal(id, "candidate", JSONObject().put("candidate", c.sdp).put("sdpMid", c.sdpMid).put("sdpMLineIndex", c.sdpMLineIndex))
        }

        override fun onAddTrack(receiver: RtpReceiver, streams: Array<MediaStream>) {
            val track = receiver.track() as? AudioTrack ?: return
            val stream = streams.firstOrNull()?.id ?: return
            track.addSink(SpeechSink { stream != musicId })
            onMain {
                tracks[stream] = track
                setMusicGain(musicLevel(members[id]?.name) * duckGain)
            }
        }

        override fun onConnectionChange(now: PeerConnectionState) = onMain {
            log("-> ${members[id]?.name}: ${now.name.lowercase()}")
            when (now) {
                PeerConnectionState.CONNECTED -> viaServer.remove(id)
                PeerConnectionState.DISCONNECTED -> viaServer.add(id) // bridges the gap
                PeerConnectionState.FAILED -> {
                    val rider = id
                    closePeer(rider, tell = false)
                    if (state.value.live && rider in members) getPeer(rider).addVoice() // keep trying
                }
                else -> Unit
            }
            render()
        }

        override fun onSignalingChange(s: SignalingState?) = Unit
        override fun onIceConnectionChange(s: PeerConnection.IceConnectionState?) = Unit
        override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
        override fun onIceGatheringChange(s: PeerConnection.IceGatheringState?) = Unit
        override fun onIceCandidatesRemoved(c: Array<out IceCandidate>?) = Unit
        override fun onAddStream(s: MediaStream?) = Unit
        override fun onRemoveStream(s: MediaStream?) = Unit
        override fun onDataChannel(c: DataChannel?) = Unit
    }

    /** Notices when a rider talks, to lower the music. Runs on an audio thread. */
    private inner class SpeechSink(private val isVoice: () -> Boolean) : AudioTrackSink {
        override fun onData(data: ByteBuffer, bits: Int, rate: Int, channels: Int, frames: Int, time: Long) {
            if (bits != 16 || !isVoice()) return
            val pcm = data.duplicate().order(ByteOrder.nativeOrder())
            var sum = 0f
            val n = frames * channels
            for (i in 0 until n) { val x = pcm.getShort(i * 2) / 32768f; sum += x * x }
            if (n > 0 && sqrt(sum / n) > SPEECH_LEVEL) { lastVoiceAt = now(); heardVoice++ }
        }
    }

    /** Counts sound that arrived over direct calls, for the device test. */
    @Volatile var heardVoice = 0
        private set

    // ---------- Screen ----------

    private fun update(change: UiState.() -> UiState) { _state.value = _state.value.change() }

    private fun render() {
        synchronized(names) {
            names.clear()
            members.forEach { (id, m) -> names[id] = m.name }
        }
        updateTargets()
        update {
            copy(
                isHost = members[myId]?.isHost == true,
                riders = members.map { (id, m) ->
                    val link = if (peers[id]?.pc?.connectionState() == PeerConnectionState.CONNECTED) Link.DIRECT else if (id in viaServer) Link.SERVER else Link.CONNECTING
                    Rider(id, m.name, m.bike, m.photo, m.online, m.isHost, id == myId, link, musicLevel(m.name))
                },
            )
        }
    }

    fun loadMusic(files: List<Uri>) { if (files.isNotEmpty() && state.value.room != null) { music.load(files); duckMusic(snap = true) } }

    private fun now() = SystemClock.elapsedRealtime()

    private fun parseIceServers(list: JSONArray) = List(list.length()) { i ->
        val s = list.getJSONObject(i)
        val urls = s.get("urls").let { u -> if (u is JSONArray) List(u.length()) { u.getString(it) } else listOf(u.toString()) }
        PeerConnection.IceServer.builder(urls).setUsername(s.optString("username")).setPassword(s.optString("credential")).createIceServer()
    }
}
