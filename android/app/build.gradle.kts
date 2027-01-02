plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Updates only install over an app signed with the same key. Without this key
// (see README) each build is signed with a throwaway debug key.
val keystore: String? = System.getenv("ANDROID_KEYSTORE_FILE")?.takeIf { it.isNotBlank() }

android {
    namespace = "com.motocomm.app"
    compileSdk { version = release(37) { minorApiLevel = 1 } }

    defaultConfig {
        applicationId = "com.motocomm.app"
        minSdk = 26
        targetSdk = 36
        versionCode = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()
        versionName = "2.0.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "SERVER", "\"${providers.gradleProperty("motocomm.server").getOrElse("")}\"")
    }

    signingConfigs {
        if (keystore != null) create("release") {
            storeFile = file(keystore)
            storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
            keyAlias = "motocomm"
            keyPassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
        }
    }

    buildTypes {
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

    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.compose.ui:ui-test-junit4:1.13.1")
    debugImplementation("androidx.compose.ui:ui-test-manifest:1.13.1")
}
