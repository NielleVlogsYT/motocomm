import java.net.URI
import java.security.MessageDigest
import java.util.zip.ZipEntry
import java.util.zip.ZipFile
import java.util.zip.ZipOutputStream
import javax.inject.Inject

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Updates only install over an app signed with the same key. Without this key
// (see README) each build is signed with a throwaway debug key.
val keystore: String? = System.getenv("ANDROID_KEYSTORE_FILE")?.takeIf { it.isNotBlank() }

// The same public settings as the web app: online server and Firebase project.
@Suppress("UNCHECKED_CAST")
val config = groovy.json.JsonSlurper().parse(rootDir.resolve("../config.json")) as Map<String, Any>
@Suppress("UNCHECKED_CAST")
val firebase = config["firebase"] as Map<String, String>

android {
    namespace = "com.motocomm.app"
    compileSdk { version = release(37) { minorApiLevel = 1 } }

    defaultConfig {
        applicationId = "com.motocomm.app"
        minSdk = 26
        targetSdk = 36
        versionCode = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()
        versionName = "2.1.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "SERVER", "\"${config["server"]}\"")
        buildConfigField("String", "FIREBASE_KEY", "\"${firebase["apiKey"]}\"")
        buildConfigField("String", "FIREBASE_PROJECT", "\"${firebase["projectId"]}\"")
        buildConfigField("String", "GOOGLE_CLIENT", "\"${firebase["googleClientId"]}\"")
        externalNativeBuild { cmake { arguments += "-DANDROID_STL=c++_shared" } } // the Node.js library needs it
    }

    signingConfigs {
        if (keystore != null) create("release") {
            storeFile = file(keystore)
            storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
            keyAlias = "motocomm"
            keyPassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
        }
    }

    externalNativeBuild { cmake { path = file("src/main/cpp/CMakeLists.txt") } }
    // Keeps the download small: the Node.js library is 60 MB unpacked.
    packaging { jniLibs { useLegacyPackaging = true } }

    buildTypes {
        debug { ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64") } }
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName(if (keystore != null) "release" else "debug")
            // Every phone since about 2015; leaves out the 32-bit PC and emulator voice libraries.
            ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") }
        }
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

// ---------- Hosting a room without internet: the same server.js, on Node.js inside the app ----------

abstract class FetchNode : DefaultTask() {
    @get:Input abstract val url: Property<String>
    @get:Input abstract val sha256: Property<String>
    @get:OutputDirectory abstract val out: DirectoryProperty

    @TaskAction fun run() {
        val zip = temporaryDir.resolve("node.zip")
        URI(url.get()).toURL().openStream().use { from -> zip.outputStream().use { from.copyTo(it) } }
        val digest = MessageDigest.getInstance("SHA-256")
        zip.inputStream().use { s -> val b = ByteArray(1 shl 16); while (true) { val n = s.read(b); if (n < 0) break; digest.update(b, 0, n) } }
        check(digest.digest().joinToString("") { "%02x".format(it) } == sha256.get()) { "The Node.js download is not the expected file" }
        ZipFile(zip).use { z ->
            for (e in z.entries()) {
                val abi = Regex("bin/([^/]+)/libnode\\.so").matchEntire(e.name)?.groupValues?.get(1) ?: continue
                val so = out.get().asFile.resolve("$abi/libnode.so").apply { parentFile.mkdirs() }
                z.getInputStream(e).use { from -> so.outputStream().use { from.copyTo(it) } }
            }
        }
        zip.delete()
    }
}

abstract class PackServer : DefaultTask() {
    @get:InputFiles @get:PathSensitive(PathSensitivity.RELATIVE) abstract val files: ConfigurableFileCollection
    @get:Internal abstract val repo: DirectoryProperty
    @get:OutputDirectory abstract val out: DirectoryProperty
    @get:Inject abstract val exec: ExecOperations
    @get:Inject abstract val fs: FileSystemOperations
    @get:Inject abstract val archives: ArchiveOperations

    @TaskAction fun run() {
        val dir = temporaryDir.resolve("host")
        fs.delete { delete(dir) }
        fs.copy {
            from(repo.dir("android/host"))
            from(repo) { include(SERVER); exclude("public/media/**") } // the app has the video already
            into(dir)
        }
        exec.exec { workingDir(dir); commandLine(if (File.separatorChar == '\\') "npm.cmd" else "npm", "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund") }
        // nodejs-mobile is built without language data, so \p{…} doesn't exist there. Our routes have plain names.
        val routes = dir.resolve("node_modules/path-to-regexp/dist/index.js")
        val plain = routes.readText().replace("\\p{ID_Start}", "a-zA-Z").replace("\\p{ID_Continue}", "a-zA-Z0-9_")
        check("\\p{" !in plain) { "path-to-regexp needs a new fix for nodejs-mobile" }
        routes.writeText(plain)
        val target = out.get().asFile.apply { mkdirs() }
        ZipOutputStream(target.resolve("host.zip").outputStream().buffered()).use { zip ->
            dir.walk().filter { it.isFile && it.extension !in listOf("map", "ts", "md") }.sorted().forEach {
                zip.putNextEntry(ZipEntry(it.relativeTo(dir).invariantSeparatorsPath))
                it.inputStream().use { from -> from.copyTo(zip) }
            }
        }
        fs.copy { from(repo.dir("public/media")); into(target) }
    }

    companion object {
        val SERVER = listOf("server.js", "accounts.js", "find-room.js", "turn-relay.js", "generate-certs.js", "config.json", "index.html", "package.json", "package-lock.json", "public/**")
    }
}

val fetchNode = tasks.register<FetchNode>("fetchNode") {
    url = "https://github.com/nodejs-mobile/nodejs-mobile/releases/download/v18.20.4/nodejs-mobile-v18.20.4-android.zip"
    sha256 = "bd7321eaa1a7602fbe0bb87302df2d79d87835cf4363fbdd17c350dbb485c2af"
}
val packServer = tasks.register<PackServer>("packServer") {
    val root = rootDir.parentFile
    repo = root
    files.from(fileTree(root) { include(PackServer.SERVER) }, fileTree(rootDir.resolve("host")))
}
androidComponents.onVariants { v ->
    v.sources.jniLibs?.addGeneratedSourceDirectory(fetchNode, FetchNode::out)
    v.sources.assets?.addGeneratedSourceDirectory(packServer, PackServer::out)
}

dependencies {
    implementation("androidx.activity:activity-compose:1.13.1")
    implementation("androidx.compose.ui:ui:1.13.1")
    implementation("androidx.compose.material3:material3:1.5.0")
    implementation("androidx.media3:media3-exoplayer:1.11.2")
    implementation("io.github.webrtc-sdk:android:150.7871.10")
    implementation("io.socket:socket.io-client:2.1.2") {
        exclude(group = "org.json", module = "json") // part of Android
    }
    implementation("com.google.zxing:core:3.5.4")
    implementation("androidx.credentials:credentials:1.6.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.6.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")

    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.compose.ui:ui-test-junit4:1.13.1")
    debugImplementation("androidx.compose.ui:ui-test-manifest:1.13.1")
}
