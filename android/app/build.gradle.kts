import java.time.Duration
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Goes up with every build, wherever it is made: minutes since the start of 2026, and the same moment written out.
val builtAt: Instant = Instant.now()
val buildNumber = Duration.between(Instant.parse("2026-01-01T00:00:00Z"), builtAt).toMinutes().toInt()
val buildName: String = "1." + DateTimeFormatter.ofPattern("yyyyMMdd.HHmm").withZone(ZoneOffset.UTC).format(builtAt)

// The web app itself, as it is on the web, minus what only a browser needs.
val pages = tasks.register<Sync>("pages") {
    from(rootDir.parentFile) { include("index.html", "icon*.png", "icon.svg", "app/**", "media/**") }
    into(layout.buildDirectory.dir("pages/www"))
}

android {
    namespace = "app.micarnet"
    compileSdk = 36
    defaultConfig {
        applicationId = "app.micarnet"
        minSdk = 29
        targetSdk = 35
        versionCode = buildNumber
        versionName = buildName
    }
    // Android only installs an update signed with the same key as what it replaces. The key is kept outside this
    // repository. Without it a build gets a name of its own beside the real app, so nobody keeps progress in one that
    // can never be updated.
    val keys = System.getenv("SIGNING_STORE")?.takeIf { it.isNotEmpty() }
    signingConfigs {
        if (keys != null) create("own") {
            storeFile = file(keys)
            storePassword = System.getenv("SIGNING_PASSWORD")
            keyAlias = "mi-carnet"
            keyPassword = System.getenv("SIGNING_PASSWORD")
        }
    }
    buildFeatures { buildConfig = true; resValues = true }
    fun com.android.build.api.dsl.ApplicationBuildType.called(test: Boolean) {
        if (test) applicationIdSuffix = ".test"
        resValue("string", "app_name", if (test) "Mi Carnet test" else "Mi Carnet")
    }
    buildTypes {
        debug { called(test = true) }
        release {
            called(test = keys == null)
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.getByName(if (keys == null) "debug" else "own")
        }
    }
    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("pages"))
    // The photos and data are read as they are; unpacking them first only costs time.
    androidResources { noCompress += listOf("webp") }
    testOptions {
        unitTests.isIncludeAndroidResources = true
        unitTests.all { it.testLogging { events("passed", "failed"); exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL } }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }
tasks.named("preBuild") { dependsOn(pages) }

dependencies {
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.3")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.14.1")
}
