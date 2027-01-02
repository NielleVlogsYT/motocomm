package com.motocomm.app

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.net.SocketTimeoutException
import javax.net.SocketFactory

private const val FIND_PORT = 47624 // also in find-room.js

/** This phone's place on a hotspot or router. [network] is null on a hotspot it shares itself. */
private class Place(val address: Inet4Address, val prefix: Int, val network: Network?)

private val Context.connectivity get() = getSystemService(ConnectivityManager::class.java)

/** Android uses mobile data for everything when the Wi-Fi has no internet, unless an app names the Wi-Fi. */
@Suppress("DEPRECATION") // the replacement only reports changes
private fun places(app: Context): List<Place> {
    val cm = app.connectivity
    val networks = cm.allNetworks.associateBy { cm.getLinkProperties(it)?.interfaceName }
    return NetworkInterface.getNetworkInterfaces().toList()
        .filter { it.isUp && !it.isLoopback && !it.isPointToPoint && !Regex("(rmnet|r_rmnet|ccmni|radio|tun|ppp|dummy|v4-|pdp).*").matches(it.name) }
        .filter { networks[it.name]?.let(cm::getNetworkCapabilities)?.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) != true }
        .flatMap { i -> i.interfaceAddresses.mapNotNull { a -> (a.address as? Inet4Address)?.takeIf { isLocalNetwork(it.hostAddress!!) }?.let { Place(it, a.networkPrefixLength.toInt(), networks[i.name]) } } }
        .sortedBy { it.network != null } // my own hotspot first: that's where the riders are
}

/** My address for the other riders, or null without a hotspot or router. */
fun ownAddress(app: Context): String? = places(app).firstOrNull()?.address?.hostAddress

fun hasInternet(app: Context): Boolean {
    val cm = app.connectivity
    return cm.getNetworkCapabilities(cm.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
}

/** Every address the server could have next to [address]: up to 1022 on a big network, else the nearest 254. */
fun neighbours(address: ByteArray, prefix: Int): List<ByteArray> {
    val bits = 32 - if (prefix in 22..30) prefix else 24
    val own = address.fold(0) { n, b -> (n shl 8) or (b.toInt() and 255) }
    val first = (own shr bits) shl bits
    return (1 until (1 shl bits) - 1).map { i -> ByteArray(4) { ((first + i) shr (24 - it * 8)).toByte() } }
}

/** Asks the whole hotspot or router which phone has this room, and returns that server's address. */
suspend fun findRoom(app: Context, code: String): String? = withContext(Dispatchers.IO) {
    val question = "MOTOCOMM?$code".toByteArray()
    val answer = Regex("MOTOCOMM!$code:(\\d+)")
    fun gateways(p: Place) = app.connectivity.getLinkProperties(p.network)?.routes.orEmpty().mapNotNull { it.gateway as? Inet4Address }.filter { !it.isAnyLocalAddress }
    fun ask(addresses: (Place) -> List<InetAddress>, wait: Long): String? {
        // New sockets each time, so a late answer to an earlier question can't hold up this one.
        val open = places(app).mapNotNull { p -> runCatching { DatagramSocket().also { p.network?.bindSocket(it); it.soTimeout = 50 } to p }.getOrNull() }
        try {
            for ((socket, place) in open) for (a in addresses(place)) {
                runCatching { socket.send(DatagramPacket(question, question.size, a, FIND_PORT)) }
            }
            Log.i("motocomm", "looking for $code from ${open.map { (_, p) -> "${p.address.hostAddress}/${p.prefix} via ${gateways(p)}" }}")
            val until = System.nanoTime() + wait * 1_000_000
            while (open.isNotEmpty() && System.nanoTime() < until) for ((socket, place) in open) {
                val packet = DatagramPacket(ByteArray(64), 64)
                try { socket.receive(packet) } catch (_: SocketTimeoutException) { continue } catch (_: java.io.IOException) { Thread.sleep(20); continue }
                val port = answer.matchEntire(String(packet.data, 0, packet.length))?.groupValues?.get(1) ?: continue
                // Some networks answer from an address that only takes searches.
                val works = runCatching { (place.network?.socketFactory ?: SocketFactory.getDefault()).createSocket().use { it.connect(InetSocketAddress(packet.address, port.toInt()), 1000) } }
                Log.i("motocomm", "$code answered from ${packet.address.hostAddress}:$port, ${works.exceptionOrNull() ?: "works"}")
                if (works.isSuccess) return "https://${packet.address.hostAddress}:$port"
            }
            return null
        } finally {
            open.forEach { it.first.close() }
        }
    }
    repeat(3) {
        // The phone that shares the hotspot is the gateway, and usually the host. So it's asked first.
        (ask(::gateways, 300) ?: ask({ p -> neighbours(p.address.address, p.prefix).map(InetAddress::getByAddress) }, 700))?.let { return@withContext it }
    }
    null
}

/** Connections to a server on the same Wi-Fi, also while that Wi-Fi has no internet. */
class LocalSockets(private val app: Context, private val host: String) : SocketFactory() {
    private fun factory(): SocketFactory {
        val server = InetAddress.getByName(host).address
        val place = runCatching { places(app) }.getOrDefault(emptyList()).firstOrNull { p -> neighbours(p.address.address, p.prefix).any { it.contentEquals(server) } }
        return place?.network?.socketFactory ?: getDefault()
    }

    override fun createSocket(): Socket = factory().createSocket()
    override fun createSocket(host: String, port: Int): Socket = factory().createSocket(host, port)
    override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int): Socket = factory().createSocket(host, port, localHost, localPort)
    override fun createSocket(host: InetAddress, port: Int): Socket = factory().createSocket(host, port)
    override fun createSocket(address: InetAddress, port: Int, localAddress: InetAddress, localPort: Int): Socket = factory().createSocket(address, port, localAddress, localPort)
}
