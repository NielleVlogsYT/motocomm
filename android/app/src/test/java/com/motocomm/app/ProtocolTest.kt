package com.motocomm.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin

class ProtocolTest {
    @Test fun invites() {
        assertEquals(Invite("https://192.168.43.1:3000", null), parseInvite(" 192.168.43.1:3000 "))
        assertEquals(Invite("https://ride.example.com", "AB2CD3"), parseInvite("https://ride.example.com/?room=ab2cd3"))
        assertEquals(Invite("https://ride.example.com", null), parseInvite("http://ride.example.com/"))
        assertNull(parseInvite("not an address"))
        assertNull(parseInvite("ftp://ride.example.com"))
        assertNull(parseInvite(""))
    }

    @Test fun onlyNumericPrivateAddressesAreLocal() {
        listOf("192.168.43.1", "10.0.2.2", "172.16.0.1").forEach { assertTrue(it, isLocalNetwork(it)) }
        listOf("172.32.0.1", "8.8.8.8", "192.168.1.evil.com", "10.0.0", "10.0.0.999", "example.com").forEach { assertFalse(it, isLocalNetwork(it)) }
    }

    @Test fun searchesTheWholeNetwork() {
        fun all(a: List<Int>, prefix: Int) = neighbours(ByteArray(4) { a[it].toByte() }, prefix).map { n -> n.joinToString(".") { (it.toInt() and 255).toString() } }
        assertEquals(List(254) { "192.168.43.${it + 1}" }, all(listOf(192, 168, 43, 87), 24))
        assertEquals(listOf("172.20.10.1", "172.20.10.14"), all(listOf(172, 20, 10, 3), 28).let { listOf(it.first(), it.last()) }) // iPhone hotspot
        assertEquals(254, all(listOf(10, 1, 2, 3), 8).size)
        assertEquals("192.168.7.254", all(listOf(192, 168, 5, 1), 22).last())
    }

    @Test fun musicSectionGetsMusicSettings() {
        val theirs = "v=0\r\nm=audio 9\r\na=mid:0\r\na=msid:V t\r\nm=audio 9\r\na=mid:1\r\na=msid:M t\r\n"
        val mine = "v=0\r\n" + listOf(0, 1).joinToString("") { "m=audio 9\r\na=mid:$it\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;useinbandfec=1\r\n" }
        val tuned = tuneOpus(mine, theirs, "M").split("m=")
        assertTrue(tuned[1].contains("a=fmtp:111 minptime=10;maxaveragebitrate=48000;useinbandfec=1\r\n"))
        assertTrue(tuned[2].contains("stereo=1;maxaveragebitrate=128000\r\n"))
        assertFalse(tuneOpus(mine, null, null).contains("stereo=1"))
    }

    @Test fun soundSurvivesTheServerRoute() {
        val jitter = JitterBuffer(1f, 0.12, 0.6)
        val chunks = mutableListOf<PcmChunk>()
        val chunker = PcmChunker("voice", 24000, chunks::add)
        for (i in 0 until 48000) chunker.add(0.4f * sin(2 * PI * 440 * i / 48000).toFloat(), 48000)
        assertEquals(25, chunks.size)
        assertEquals(24000.0, chunks[0].rate, 0.0)
        // Played in step with arrival, like a real call: 40 ms in, 40 ms out.
        val out = mutableListOf<Float>()
        for (c in chunks) {
            jitter.push(c.rate, c.end, c.data)
            repeat(4) { FloatArray(480).also { jitter.mixInto(it, 48000, 1f); out += it.toList() } }
        }
        val steady = out.drop(14400).take(28800)
        assertEquals(0.4f, steady.max(), 0.02f)
        assertEquals(440.0 * 0.6, steady.zipWithNext().count { (a, b) -> a < 0 && b >= 0 }.toDouble(), 4.0)
        assertTrue("no clicks", steady.zipWithNext().all { (a, b) -> abs(a - b) < 0.05f })
    }

    @Test fun silenceIsNotSent() {
        val chunks = mutableListOf<PcmChunk>()
        val chunker = PcmChunker("voice", 24000, chunks::add)
        repeat(4800) { chunker.add(0.5f, 48000) }
        repeat(96000) { chunker.add(0f, 48000) }
        assertTrue(chunks.size in 14..16)
        assertTrue(chunks.last().end)
        assertFalse(chunks.dropLast(1).any { it.end })
    }

    @Test fun lateListenerJumpsAheadInsteadOfLagging() {
        val jitter = JitterBuffer(0.5f, 0.12, 0.6)
        val loud = ByteArray(1920) { if (it % 2 == 1) 0x7f else 0 }
        repeat(100) { jitter.push(24000.0, false, loud) } // 4 s at once
        var played = 0
        while (jitter.mixInto(FloatArray(480), 48000, 1f) > 0.1f) played++
        assertTrue("$played", played in 50..62) // about 0.6 s
        assertTrue(FloatArray(480).also { jitter.mixInto(it, 48000, 1f) }.all { abs(it) <= 0.51f })
    }
}
