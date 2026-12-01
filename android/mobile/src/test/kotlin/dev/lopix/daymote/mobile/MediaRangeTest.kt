package dev.lopix.daymote.mobile

import dev.lopix.daymote.core.CaptureApi
import dev.lopix.daymote.core.CaptureApiConfig
import dev.lopix.daymote.core.MediaKind
import dev.lopix.daymote.core.ReaderMediaAsset
import java.io.IOException
import java.util.Collections
import java.util.UUID
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class MediaRangeTest {
    private val token = "dm1.${"a".repeat(32)}.phone.${"b".repeat(32)}.${"t".repeat(43)}"

    @Test
    fun `random playback reads stream exact bounded ranges through the authorized API and reuse cached blocks`() {
        val original = ByteArray(700_000) { (it * 31 % 251).toByte() }
        val memory = UUID.randomUUID()
        val asset = ReaderMediaAsset(UUID.randomUUID(), MediaKind.VIDEO, "video.mp4", "video/mp4", original.size.toLong(), "ready")
        val ranges = Collections.synchronizedList(mutableListOf<String>())
        MockWebServer().use { server ->
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.getHeader("Authorization") != "Bearer $token" ||
                        request.path != "/api/v1/memories/$memory/assets/${asset.id}/content") return MockResponse().setResponseCode(401)
                    val (start, end) = request.getHeader("Range")!!.removePrefix("bytes=").split('-').map(String::toInt)
                    ranges += "$start-$end"
                    return MockResponse().setResponseCode(206).setHeader("Content-Type", "video/mp4")
                        .setHeader("Content-Range", "bytes $start-$end/${original.size}")
                        .setBody(okio.Buffer().write(original.copyOfRange(start, end + 1)))
                }
            }
            val api = CaptureApi(CaptureApiConfig(server.url("/api/v1").toString(), token, allowDebugHttp = true))
            val reader = RangeReader(asset.sizeBytes, blockBytes = 128 * 1024, cachedBlocks = 2) { offset, length ->
                api.readMediaRange(memory, asset, offset, length)
            }
            val copy = ByteArray(original.size)
            // Read the tail first, then the whole file in odd-sized chunks, as a player seeking to metadata would.
            for (position in listOf(600_000L, 650_000L) + (0L until original.size step 50_001)) {
                var at = position
                val end = minOf(original.size.toLong(), position + 50_001)
                while (at < end) {
                    val read = reader.readAt(at, copy, at.toInt(), (end - at).toInt())
                    assertTrue(read > 0)
                    at += read
                }
            }
            assertArrayEquals(original, copy)
            assertEquals(-1, reader.readAt(original.size.toLong(), copy, 0, 10))
            assertTrue("Ranges stay within one block", ranges.all { range ->
                val (start, end) = range.split('-').map(String::toInt)
                end - start + 1 <= 128 * 1024 && start % (128 * 1024) == 0
            })
            assertEquals(ranges.size, reader.requests)
            assertTrue("Cached blocks avoid refetching the next sequential reads", reader.requests < 2 * ranges.distinct().size)
            reader.close()
            assertThrows(IOException::class.java) { reader.readAt(0, copy, 0, 10) }
        }
    }

    @Test
    fun `a short range or a failed request becomes a playback error instead of corrupt data`() {
        val reader = RangeReader(1000, blockBytes = 256) { _, length -> ByteArray(length - 1) }
        assertThrows(IOException::class.java) { reader.readAt(0, ByteArray(10), 0, 10) }
        val denied = RangeReader(1000) { _, _ -> throw IOException("denied") }
        assertThrows(IOException::class.java) { denied.readAt(10, ByteArray(10), 0, 10) }
        assertThrows(IOException::class.java) { denied.readAt(0, ByteArray(10), 5, 10) }
    }
}
