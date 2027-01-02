package com.motocomm.app

import android.content.SharedPreferences
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.FormBody
import okhttp3.MediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

data class Account(val uid: String, val email: String, val name: String = "", val bike: String = "", val photo: String = "")

/** Logged in again by hand only: the account is gone or its password changed. */
class LoggedOut : Exception("Please log in again.")

/**
 * Rider accounts: Google's Firebase over its plain web API, the same as
 * public/js/account.js. Logging in is needed once; the phone remembers it, also
 * without internet.
 */
class Accounts(private val prefs: SharedPreferences) {
    val available get() = testServer != null || BuildConfig.FIREBASE_PROJECT.isNotEmpty()

    /** Set by the device test, which has no internet. */
    @Volatile var testServer: String? = null
    private val project get() = if (testServer == null) BuildConfig.FIREBASE_PROJECT else "test-project"

    var saved: Account? = prefs.getString("account", null)?.let { runCatching { JSONObject(it) }.getOrNull() }
        ?.let { Account(it.getString("uid"), it.optString("email"), it.optString("name"), it.optString("bike"), it.optString("photo")) }
        private set
    private var refreshToken = prefs.getString("refreshToken", null)
    private var idToken = ""
    private var validUntil = 0L

    private val http = OkHttpClient.Builder().callTimeout(20, TimeUnit.SECONDS).build()

    private class HttpProblem(val status: Int, message: String) : Exception(message)

    private suspend fun call(url: String, body: RequestBody?, method: String = "POST", token: String? = null): JSONObject = withContext(Dispatchers.IO) {
        val address = testServer?.let { url.replaceFirst("https:/", it) } ?: url
        val request = Request.Builder().url(address).method(method, body)
        if (token != null) request.header("Authorization", "Bearer $token")
        val (status, text) = try {
            http.newCall(request.build()).execute().use { it.code() to (it.body()?.string() ?: "") }
        } catch (_: IOException) {
            throw Problem("No internet. Check your connection and try again.")
        }
        val json = runCatching { JSONObject(text) }.getOrDefault(JSONObject())
        if (status in 200..299) return@withContext json
        val code = (json.optJSONObject("error")?.optString("message")?.takeIf { it.isNotEmpty() } ?: "$status").substringBefore(' ')
        throw HttpProblem(status, MESSAGES[code] ?: "Something went wrong ($code). Try again.")
    }

    private fun json(vararg values: Pair<String, Any>): RequestBody = body(JSONObject(values.toMap()))
    private fun body(json: JSONObject) = RequestBody.create(MediaType.parse("application/json"), json.toString())

    private suspend fun auth(action: String, body: RequestBody) =
        call("https://identitytoolkit.googleapis.com/v1/accounts:$action?key=${BuildConfig.FIREBASE_KEY}", body)

    suspend fun signUp(email: String, password: String, name: String, bike: String) =
        enter(auth("signUp", json("email" to email, "password" to password, "returnSecureToken" to true)), name, bike)

    suspend fun logIn(email: String, password: String) =
        enter(auth("signInWithPassword", json("email" to email, "password" to password, "returnSecureToken" to true)))

    suspend fun google(credential: String) =
        enter(auth("signInWithIdp", json("postBody" to "id_token=$credential&providerId=google.com", "requestUri" to "http://localhost", "returnSecureToken" to true)))

    suspend fun resetPassword(email: String) { auth("sendOobCode", json("requestType" to "PASSWORD_RESET", "email" to email)) }

    /** After any way of logging in. A new rider brings a [name]. */
    private suspend fun enter(res: JSONObject, name: String? = null, bike: String = "") {
        val email = res.optString("email")
        remember(res.getString("idToken"), res.getString("refreshToken"), res.getLong("expiresIn"))
        saved = Account(res.getString("localId"), email)
        try {
            if (name == null) try { profile("GET", null) } catch (e: HttpProblem) { if (e.status != 404) throw e }
            if (saved!!.name.isEmpty()) save(name ?: res.optString("displayName").ifEmpty { email.substringBefore('@') }.take(24), bike, "")
        } catch (e: Exception) {
            logOut()
            throw e
        }
    }

    suspend fun save(name: String, bike: String, photo: String) {
        val fields = JSONObject()
        for ((k, v) in listOf("name" to name, "bike" to bike, "photo" to photo)) fields.put(k, JSONObject().put("stringValue", v))
        profile("PATCH", JSONObject().put("fields", fields))
    }

    private suspend fun profile(method: String, values: JSONObject?) {
        val me = saved ?: throw LoggedOut()
        val res = call("https://firestore.googleapis.com/v1/projects/$project/databases/(default)/documents/users/${me.uid}", values?.let(::body), method, token())
        fun field(k: String) = res.optJSONObject("fields")?.optJSONObject(k)?.optString("stringValue") ?: ""
        saved = me.copy(name = field("name"), bike = field("bike"), photo = field("photo"))
        store()
    }

    /** Proof of login for the server, renewed when needed. */
    suspend fun token(): String {
        if (System.currentTimeMillis() < validUntil) return idToken
        val refresh = refreshToken ?: throw LoggedOut()
        try {
            val res = call(
                "https://securetoken.googleapis.com/v1/token?key=${BuildConfig.FIREBASE_KEY}",
                FormBody.Builder().add("grant_type", "refresh_token").add("refresh_token", refresh).build(),
            )
            remember(res.getString("id_token"), res.getString("refresh_token"), res.getLong("expires_in"))
            store()
            return idToken
        } catch (e: HttpProblem) {
            if (e.status != 400) throw e
            logOut()
            throw LoggedOut()
        }
    }

    private fun remember(token: String, refresh: String, seconds: Long) {
        idToken = token
        refreshToken = refresh
        validUntil = System.currentTimeMillis() + (seconds - 300) * 1000
    }

    private fun store() {
        val me = saved ?: return
        val json = JSONObject().put("uid", me.uid).put("email", me.email).put("name", me.name).put("bike", me.bike).put("photo", me.photo)
        prefs.edit().putString("account", json.toString()).putString("refreshToken", refreshToken).apply()
    }

    fun logOut() {
        saved = null
        refreshToken = null
        validUntil = 0
        prefs.edit().remove("account").remove("refreshToken").apply()
    }

    private companion object {
        val MESSAGES = mapOf(
            "EMAIL_EXISTS" to "There is already an account with that email. Log in instead.",
            "INVALID_LOGIN_CREDENTIALS" to "That email and password don't match. Check both, or reset your password.",
            "INVALID_PASSWORD" to "That email and password don't match. Check both, or reset your password.",
            "EMAIL_NOT_FOUND" to "There is no account with that email yet. Create one.",
            "INVALID_EMAIL" to "That doesn't look like an email address.",
            "WEAK_PASSWORD" to "Use a password of at least 6 characters.",
            "TOO_MANY_ATTEMPTS_TRY_LATER" to "Too many tries. Wait a few minutes, then try again.",
            "USER_DISABLED" to "This account is switched off.",
        )
    }
}
