package dev.lopix.daymote.nativecapture

import dev.lopix.daymote.core.CaptureMethod
import dev.lopix.daymote.core.CaptureSource
import dev.lopix.daymote.core.LocalMediaException
import dev.lopix.daymote.core.MediaCancellation
import dev.lopix.daymote.core.MediaKind
import dev.lopix.daymote.core.MemoryCreate
import java.io.File
import java.io.IOException
import java.time.Instant
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MediaOutboxTest {
    @get:Rule val temp = TemporaryFolder()
    private val owner = "a".repeat(32)
    private val time = Instant.parse("2026-11-29T09:00:00.123456Z")
    private val payload = ByteArray(192 * 1024) { (it % 256).toByte() }

    @Test
    fun `interruption and invalid or lost finalization keep files and replay the same manifest`() {
        MockWebServer().use { server ->
            val fixture = fixture(server)
            val first = fixture.job
            val asset = first.memory.assets.single()
            val file = fixture.queue.savedFile(first, asset.id)
            server.enqueue(enrollment())
            server.enqueue(response(201, receipt(first, false)))
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_DURING_REQUEST_BODY))
            assertEquals(MediaDrain.RETRY, fixture.drain())
            assertEquals(MediaFailure.INTERRUPTED, fixture.queue.jobs.single().failure)
            val initial = requests(server, 3)[1].body.readUtf8()
            assertArrayEquals(payload, file.readBytes())

            server.enqueue(enrollment())
            server.enqueue(response(200, receipt(first, false)))
            server.enqueue(response(201, upload(first)))
            server.enqueue(response(200, receipt(first, true).replace(asset.sha256, "0".repeat(64))))
            assertEquals(MediaDrain.RETRY, fixture.drain())
            val invalid = requests(server, 4)
            assertEquals(initial, invalid[1].body.readUtf8())
            assertArrayEquals(payload, invalid[2].body.readByteArray())
            assertEquals("image/png", invalid[2].getHeader("Content-Type"))
            assertEquals(MediaFailure.UNCONFIRMED, fixture.queue.jobs.single().failure)
            assertEquals(MediaState.UPLOADED, fixture.queue.jobs.single().progress().assets.single().state)
            assertNull(fixture.queue.synced)
            assertTrue(file.exists())

            server.enqueue(enrollment())
            server.enqueue(response(200, receipt(first, true)))
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
            assertEquals(MediaDrain.RETRY, fixture.drain())
            assertEquals(initial, requests(server, 3)[1].body.readUtf8())
            assertTrue(file.exists())
            assertNull(fixture.queue.synced)

            // Recreate the transfer state around the same durable file and committed metadata.
            val reopened = fixture.copy(queue = MemoryMediaStore(fixture.files, fixture.queue.jobs.toMutableList()))
            server.enqueue(enrollment())
            server.enqueue(response(200, receipt(first, true)))
            server.enqueue(response(200, receipt(first, true)))
            assertEquals(MediaDrain.DONE, reopened.drain())
            val replay = requests(server, 3)
            assertEquals(initial, replay[1].body.readUtf8())
            assertEquals("/api/v1/memories/${first.memory.id}/finalize", replay[2].path)
            assertEquals(MediaState.SYNCED, reopened.queue.synced?.progress()?.state)
            assertFalse(file.exists())
        }
    }

    @Test
    fun `auth pauses its generation and re-enrollment cannot send a foreign queue`() {
        MockWebServer().use { server ->
            val fixture = fixture(server)
            server.enqueue(enrollment("f".repeat(32)))
            assertEquals(MediaDrain.DONE, fixture.drain())
            assertEquals(MediaState.AUTH_PAUSED, fixture.queue.jobs.single().state)
            assertEquals(MediaDrain.DONE, fixture.drain())
            assertEquals(MediaDrain.DONE, fixture.drain(scope = "wrong destination"))
            assertEquals(1, server.requestCount)
            assertEquals("/api/v1/auth/device", server.takeRequest().path)
            val replacement = DeviceConnection(fixture.connection.url,
                "dm1.$owner.capture.${"c".repeat(32)}.${"y".repeat(43)}", true)
            assertEquals(fixture.connection.scope, replacement.scope)
            server.enqueue(enrollment())
            server.enqueue(response(200, receipt(fixture.job, true)))
            server.enqueue(response(200, receipt(fixture.job, true)))
            assertEquals(MediaDrain.DONE, fixture.copy(connection = replacement).drain())
            assertEquals(MediaState.SYNCED, fixture.queue.synced?.state)
            assertEquals(fixture.job.memory.id, fixture.queue.synced?.memory?.id)
        }
    }

    @Test
    fun `cancelling a blocked socket interrupts promptly and leaves the original queued`() {
        MockWebServer().use { server ->
            val fixture = fixture(server)
            server.enqueue(enrollment())
            server.enqueue(response(201, receipt(fixture.job, false)))
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
            val cancellation = MediaCancellation()
            val executor = Executors.newSingleThreadExecutor()
            try {
                val task = executor.submit<MediaDrain> { fixture.drain(cancellation = cancellation) }
                assertEquals("PUT", requests(server, 3).last().method)
                cancellation.cancel()
                assertEquals(MediaDrain.DONE, task.get(5, TimeUnit.SECONDS))
                assertEquals(MediaState.PENDING, fixture.queue.jobs.single().progress().state)
                assertTrue(fixture.queue.savedFile(fixture.job, fixture.job.memory.assets.single().id).exists())
                assertNull(fixture.queue.synced)
            } finally { executor.shutdownNow() }
        }
    }

    @Test
    fun `disk and queue limits leave no accepted or orphaned files and reap retains referenced files`() {
        val root = temp.newFolder("private-storage")
        val files = MediaFiles(root) {}
        val draft = draft()
        val input = source()
        assertThrows(LocalMediaException::class.java) { files.stage(draft, listOf(input), 10) {} }
        assertEquals(0L, files.usedBytes())
        val broken = MediaFiles(root) { throw IOException("Injected fsync failure") }
        assertThrows(IOException::class.java) { broken.stage(draft, listOf(input), MediaFiles.QUEUE_BYTES) {} }
        assertEquals(0L, files.usedBytes())
        val (saved, _) = files.stage(draft, listOf(input), MediaFiles.QUEUE_BYTES) {}
        val (orphan, _) = files.stage(draft, listOf(input), MediaFiles.QUEUE_BYTES) {}
        files.reap(setOf(saved))
        assertArrayEquals(payload, files.file(saved, input.id).readBytes())
        assertFalse(files.file(orphan, input.id).exists())
    }

    @Test
    fun `queue prioritizes pending media after quota failure and blocks integrity rejection`() {
        MockWebServer().use { server ->
            val fixture = fixture(server)
            val (directory, second) = fixture.files.stage(draft(), listOf(source()), MediaFiles.QUEUE_BYTES) {}
            fixture.queue.jobs.add(MediaJob(fixture.connection.scope, second, directory))
            server.enqueue(enrollment())
            server.enqueue(response(201, receipt(fixture.job, false)))
            server.enqueue(response(507, """{"detail":"quota_exceeded"}"""))
            assertEquals(MediaDrain.CONTINUE, fixture.drain())
            assertEquals(MediaFailure.SERVER, fixture.queue.jobs.first().failure)
            assertEquals("PUT", requests(server, 3).last().method)
            val next = fixture.queue.jobs.last()
            server.enqueue(enrollment())
            server.enqueue(response(201, receipt(next, false)))
            server.enqueue(response(422, """{"detail":"digest_mismatch"}"""))
            assertEquals(MediaDrain.CONTINUE, fixture.drain())
            assertEquals(MediaState.BLOCKED, fixture.queue.jobs.last().state)
            assertTrue(fixture.queue.savedFile(next, second.assets.single().id).exists())
            assertTrue(requests(server, 3)[1].body.readUtf8().contains(second.id.toString()))
        }
    }

    @Test
    fun `an HTTP success with the wrong upload identity cannot advance the asset or call finalize`() {
        MockWebServer().use { server ->
            val fixture = fixture(server)
            server.enqueue(enrollment())
            server.enqueue(response(201, receipt(fixture.job, false)))
            server.enqueue(response(201, upload(fixture.job).replace(
                fixture.job.memory.assets.single().id.toString(), UUID.randomUUID().toString(),
            )))
            assertEquals(MediaDrain.RETRY, fixture.drain())
            assertEquals(MediaFailure.UNCONFIRMED, fixture.queue.jobs.single().failure)
            assertEquals(MediaState.RETRYABLE, fixture.queue.jobs.single().progress().assets.single().state)
            assertEquals(3, server.requestCount)
            assertNull(fixture.queue.synced)
        }
    }

    private fun draft() = MemoryCreate(UUID.randomUUID(), CaptureMethod.MEDIA_IMPORT, CaptureSource.ANDROID, time)
    private fun source() = MediaInput(UUID.randomUUID(), MediaKind.IMAGE, "fixture.png", "image/png") { payload.inputStream() }
    private fun fixture(server: MockWebServer): Fixture {
        val connection = DeviceConnection(server.url("/api/v1").toString(),
            "dm1.$owner.capture.${"b".repeat(32)}.${"x".repeat(43)}", true)
        val files = MediaFiles(temp.newFolder()) {}
        val (directory, memory) = files.stage(draft(), listOf(source()), MediaFiles.QUEUE_BYTES) {}
        val job = MediaJob(connection.scope, memory, directory)
        return Fixture(connection, files, job, MemoryMediaStore(files, mutableListOf(job)))
    }

    private data class Fixture(val connection: DeviceConnection, val files: MediaFiles, val job: MediaJob, val queue: MemoryMediaStore) {
        fun drain(scope: String = connection.scope, cancellation: MediaCancellation = MediaCancellation()) =
            drainMedia(queue, scope, connection.mediaAuthKey, connection.client(), cancellation, { true }, { true }, {})
    }

    private class MemoryMediaStore(val files: MediaFiles, val jobs: MutableList<MediaJob>) : MediaQueueStore {
        var synced: MediaJob? = null
        override fun mediaJobs(scope: String) = jobs.filter { it.scope == scope }
        override fun savedFile(job: MediaJob, asset: UUID): File = files.file(job.directory, asset)
        override fun updateMedia(job: MediaJob) { jobs[jobs.indexOfFirst { it.directory == job.directory }] = job }
        override fun acknowledgeMedia(job: MediaJob) {
            synced = job.copy(state = MediaState.SYNCED)
            jobs.remove(job)
            files.release(job.directory)
        }
    }

    private fun enrollment(id: String = owner) = response(200, """{"owner_id":"$id","role":"capture"}""")
    private fun response(status: Int, body: String) = MockResponse().setResponseCode(status).setBody(body)
    private fun requests(server: MockWebServer, count: Int) = List(count) {
        requireNotNull(server.takeRequest(5, TimeUnit.SECONDS)) { "Expected HTTP request did not arrive." }
    }

    private fun receipt(job: MediaJob, ready: Boolean): String {
        val asset = job.memory.assets.single()
        val state = if (ready) "ready" else "pending"
        return """{"id":"${job.memory.id}","captured_at":"$time","received_at":"$time","state":"$state","assets":[
            {"id":"${asset.id}","state":"$state","size_bytes":${asset.sizeBytes},"sha256":"${asset.sha256}","failure":null}]}"""
    }

    private fun upload(job: MediaJob): String {
        val asset = job.memory.assets.single()
        return """{"memory_id":"${job.memory.id}","asset_id":"${asset.id}","state":"ready",
            "memory_state":"ready","size_bytes":${asset.sizeBytes},"sha256":"${asset.sha256}"}"""
    }
}
