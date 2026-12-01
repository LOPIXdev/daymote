package dev.lopix.daymote.mobile

import java.io.IOException

/**
 * Random access over a private original through authorized range requests. Memory stays bounded: at most
 * [cachedBlocks] blocks of [blockBytes] are kept, and nothing is written to disk or a shared cache. [fetch] must
 * return exactly the requested range; it runs on the player's own I/O thread.
 */
internal class RangeReader(
    val size: Long,
    private val blockBytes: Int = 256 * 1024,
    private val cachedBlocks: Int = 4,
    private val fetch: (offset: Long, length: Int) -> ByteArray,
) {
    private val cache = object : LinkedHashMap<Long, ByteArray>(cachedBlocks, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<Long, ByteArray>?) = size > cachedBlocks
    }
    @Volatile private var closed = false
    var requests = 0
        private set

    init {
        require(size > 0 && blockBytes > 0 && cachedBlocks > 0)
    }

    /** Copies up to [length] bytes at [position], returning the count, or -1 at the end of the original. */
    @Synchronized
    fun readAt(position: Long, buffer: ByteArray, offset: Int, length: Int): Int {
        if (closed) {
            cache.clear()
            throw IOException("Playback source closed.")
        }
        if (position < 0 || offset < 0 || length < 0 || offset + length > buffer.size) throw IOException("Invalid read.")
        if (position >= size) return -1
        if (length == 0) return 0
        val index = position / blockBytes
        val start = index * blockBytes
        val expected = minOf(blockBytes.toLong(), size - start).toInt()
        val block = cache[index] ?: fetch(start, expected).also {
            if (it.size != expected) throw IOException("Unexpected media range length.")
            requests++
            if (closed) throw IOException("Playback source closed.")
            cache[index] = it
        }
        val within = (position - start).toInt()
        val count = minOf(length, block.size - within)
        System.arraycopy(block, within, buffer, offset, count)
        return count
    }

    /** Not synchronized, so releasing a player never waits for an in-flight range request. */
    fun close() {
        closed = true
    }
}
