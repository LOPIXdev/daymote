plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
}

android {
    namespace = "dev.lopix.daymote.mobile"
    compileSdk = 35

    defaultConfig {
        applicationId = "dev.lopix.daymote.mobile"
        minSdk = 31
        targetSdk = 35
        versionCode = 1
        versionName = "0.1"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    sourceSets.named("test") {
        java.srcDir(rootProject.file("native/src/sharedTest/kotlin"))
    }
    sourceSets.named("androidTest") {
        assets.srcDir(rootProject.file("../backend/tests/fixtures/sp34"))
    }
}

kotlin {
    jvmToolchain(17)
}

dependencies {
    implementation(project(":core"))
    implementation(project(":native"))
    implementation(platform(libs.compose.bom))
    implementation(libs.activity.compose)
    implementation(libs.androidx.core.ktx)
    implementation(libs.compose.foundation)
    implementation(libs.compose.material3)
    testImplementation(libs.junit)
    testImplementation(libs.mockwebserver)
    testImplementation(libs.serialization.json)
    testImplementation(libs.coroutines.test)
    androidTestImplementation(libs.android.test.runner)
    androidTestImplementation(libs.junit)
    androidTestImplementation(libs.serialization.json)
    androidTestImplementation(libs.androidx.core.ktx)
}
