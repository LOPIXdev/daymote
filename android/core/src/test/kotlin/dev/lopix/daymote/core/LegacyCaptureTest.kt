package dev.lopix.daymote.core

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LegacyCaptureTest {
    // Gradle runs module tests from android/core. The fixture is shared with the backend and web suites.
    private val fixture = Json.parseToJsonElement(File("../../docs/contracts/legacy-queue-conversion.json").readText()).jsonObject

    @Test
    fun `legacy queued bodies convert exactly as the shared cross-client fixture specifies`() {
        val valid = fixture.getValue("valid").jsonArray
        assertEquals(4, valid.size)
        for (case in valid.map { it.jsonObject }) {
            val name = case.getValue("name").jsonPrimitive.content
            val converted = checkNotNull(legacyCaptureToMemory(case.getValue("legacy").toString())) { name }
            assertEquals(name, case.getValue("canonical"), Json.parseToJsonElement(Json.encodeToString(converted)))
        }
        for (case in fixture.getValue("invalid").jsonArray.map { it.jsonObject }) {
            assertNull(case.getValue("name").jsonPrimitive.content, legacyCaptureToMemory(case.getValue("legacy").toString()))
        }
    }

    @Test
    fun `malformed and non-microsecond bodies are rejected for quarantine instead of guessed`() {
        val base = fixture.getValue("valid").jsonArray.first().jsonObject.getValue("legacy").jsonObject
        fun with(key: String, value: String) = JsonObject(base + (key to Json.parseToJsonElement(value))).toString()
        for (body in listOf(
            "", "[]", "not json", with("source", "\"dropi\""), with("captured_at", "\"2026-11-29T08:15:30.1234567Z\""),
            with("captured_at", "\"yesterday\""), with("id", "\"1-1-1-1-1\""), with("text", "7"),
        )) {
            assertNull(body, legacyCaptureToMemory(body))
        }
    }
}
