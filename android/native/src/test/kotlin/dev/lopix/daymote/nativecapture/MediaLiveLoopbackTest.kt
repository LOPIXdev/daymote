package dev.lopix.daymote.nativecapture

import dev.lopix.daymote.core.MediaCancellation
import dev.lopix.daymote.core.MediaKind
import dev.lopix.daymote.core.MemoryCreate
import java.io.File
import java.util.UUID
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * Second half of the live phone media chain. Reads the drafts MediaCaptureLiveTest handed to the outbox contract,
 * stages them with the production [MediaFiles], and runs the production [drainMedia] against the disposable API
 * started by tools/kotlin_live_loopback.py. SQLite persistence and WorkManager scheduling are covered by the native
 * instrumentation suite instead; this store keeps jobs in memory.
 */
class MediaLiveLoopbackTest {
    @get:Rule val temp = TemporaryFolder()

    @Test
    fun `staged phone photo, audio, video and imported audio stream, finalize and acknowledge over live HTTP`() {
        val exchange = System.getenv("DAYMOTE_LIVE_EXCHANGE")
        assumeTrue("Live loopback is driven by tools/kotlin_live_loopback.py", exchange != null)
        val handoff = File(exchange!!, "phone-handoff")
        val drafts = handoff.listFiles().orEmpty().filter(File::isDirectory).sortedBy(File::getName)
        assertEquals("Run MediaCaptureLiveTest before this test.", 4, drafts.size)
        val input = Json.parseToJsonElement(File(exchange, "input.json").readText()).jsonObject
        val connection = DeviceConnection(input.getValue("api").jsonPrimitive.content,
            input.getValue("phone_token").jsonPrimitive.content, true)
        val root = temp.newFolder("media")
        val files = MediaFiles(root) {}
        val queue = Store(files)
        for (directory in drafts) {
            val draft = Json.decodeFromString(MemoryCreate.serializer(), File(directory, "memory.json").readText())
            val inputs = Json.parseToJsonElement(File(directory, "inputs.json").readText()).jsonArray.map { element ->
                val item = element.jsonObject
                fun text(key: String) = item.getValue(key).jsonPrimitive.content
                val id = UUID.fromString(text("id"))
                MediaInput(id, MediaKind.valueOf(text("kind")), text("filename"), text("mime")) { File(directory, id.toString()).inputStream() }
            }
            val (staged, memory) = files.stage(draft, inputs, Long.MAX_VALUE) {}
            assertEquals(draft.copy(assets = memory.assets), memory)
            for (asset in memory.assets) assertArrayEquals(File(directory, asset.id.toString()).readBytes(), files.file(staged, asset.id).readBytes())
            queue.jobs += MediaJob(connection.scope, memory, staged)
        }
        repeat(4) {
            if (queue.jobs.isNotEmpty()) {
                drainMedia(queue, connection.scope, connection.mediaAuthKey, connection.client(), MediaCancellation(), { true }, { true }, {})
            }
        }
        assertTrue("Every job must be acknowledged: ${queue.jobs.map { it.state to it.failure }}", queue.jobs.isEmpty())
        assertEquals(4, queue.synced.size)
        assertTrue("Acknowledged originals must be released", root.walkTopDown().none { it.isFile })
        File(exchange, "native-media-output.json").writeText(JsonArray(queue.synced.map { job ->
            JsonObject(mapOf("memory_id" to JsonPrimitive(job.memory.id.toString()),
                "asset_id" to JsonPrimitive(job.memory.assets.single().id.toString()),
                "sha256" to JsonPrimitive(job.memory.assets.single().sha256),
                "handoff" to JsonPrimitive(File(drafts.first { it.name.endsWith(job.memory.id.toString()) },
                    job.memory.assets.single().id.toString()).absolutePath)))
        }).toString())
    }

    private class Store(private val files: MediaFiles) : MediaQueueStore {
        val jobs = mutableListOf<MediaJob>()
        val synced = mutableListOf<MediaJob>()
        override fun mediaJobs(scope: String) = jobs.filter { it.scope == scope }
        override fun savedFile(job: MediaJob, asset: UUID): File = files.file(job.directory, asset)
        override fun updateMedia(job: MediaJob) { jobs[jobs.indexOfFirst { it.directory == job.directory }] = job }
        override fun acknowledgeMedia(job: MediaJob) {
            check(jobs.removeIf { it.directory == job.directory })
            synced += job
            files.release(job.directory)
        }
    }
}
