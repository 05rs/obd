plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "dev.obddrive.bridge"
    compileSdk = 34
    defaultConfig {
        applicationId = "dev.obddrive.bridge"
        minSdk = 26
        targetSdk = 34
        versionCode = 5
        versionName = "0.5"
    }
    buildTypes { release { isMinifyEnabled = false } }
    buildFeatures { buildConfig = true }
    packaging { resources { excludes += setOf("META-INF/versions/9/OSGI-INF/MANIFEST.MF", "META-INF/LICENSE*", "META-INF/NOTICE*", "META-INF/DEPENDENCIES") } }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("org.java-websocket:Java-WebSocket:1.5.7")
    implementation("androidx.work:work-runtime-ktx:2.9.1")
    implementation("org.bouncycastle:bcpkix-jdk18on:1.78.1")   // self-signed certificate for the sync server
    implementation("org.slf4j:slf4j-nop:2.0.13")
}
