package com.example.player

import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.util.Log
import android.view.TextureView
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import com.example.data.M3uRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.concurrent.TimeUnit

private const val TAG = "ADMxTVPlayerManager"

private const val DEFAULT_BROWSER_UA =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
private const val VLC_FALLBACK_UA = "VLC/3.0.20 LibVLC/3.0.20"

data class PlayerRuntimeState(
    val isPlaying: Boolean = false,
    val isBuffering: Boolean = false,
    val hasError: Boolean = false,
    val errorMessage: String? = null,
    val videoWidth: Int = 0,
    val videoHeight: Int = 0,
    val currentPositionMs: Long = 0L,
    val durationMs: Long = 0L,
    val bufferedPositionMs: Long = 0L,
    val playbackSpeed: Float = 1.0f,
    val isMuted: Boolean = false
)

private sealed interface PreflightOutcome {
    data class Playable(
        val playUrl: String,
        val userAgent: String,
        val referrer: String?,
        val stage: Int
    ) : PreflightOutcome

    data class Denied(val httpCode: Int) : PreflightOutcome

    data object FallbackDirect : PreflightOutcome
}

@OptIn(UnstableApi::class)
class ADMxTVPlayerManager(context: Context) {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var preflightJob: Job? = null

    private val probeClient = OkHttpClient.Builder()
        .connectTimeout(4, TimeUnit.SECONDS)
        .readTimeout(4, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build()

    private val trackSelector = DefaultTrackSelector(context)

    // Tuned for ultra-fast channel zapping + stall-resistant live & VOD buffering
    private val loadControl = DefaultLoadControl.Builder()
        .setBufferDurationsMs(
            /* minBufferMs = */ 15_000,
            /* maxBufferMs = */ 45_000,
            /* bufferForPlaybackMs = */ 1_200,
            /* bufferForPlaybackAfterRebufferMs = */ 2_500
        )
        .setPrioritizeTimeOverSizeThresholds(true)
        .build()

    private val httpFactory = DefaultHttpDataSource.Factory()
        .setUserAgent(DEFAULT_BROWSER_UA)
        .setConnectTimeoutMs(12_000)
        .setReadTimeoutMs(15_000)
        .setAllowCrossProtocolRedirects(true)

    val player: ExoPlayer = ExoPlayer.Builder(context)
        .setTrackSelector(trackSelector)
        .setLoadControl(loadControl)
        .setMediaSourceFactory(DefaultMediaSourceFactory(httpFactory))
        .build()

    private val _state = MutableStateFlow(PlayerRuntimeState())
    val state: StateFlow<PlayerRuntimeState> = _state.asStateFlow()

    private var currentStreamUrl: String = ""
    private var currentUserAgent: String? = null
    private var currentReferrer: String? = null
    private var currentAutoPlay: Boolean = true
    private var currentResumeMs: Long = 0L
    private var retryStage: Int = 0
    private var attachedTextureView: TextureView? = null
    private var isLowData: Boolean = false

    init {
        player.addListener(object : Player.Listener {
            override fun onIsPlayingChanged(isPlaying: Boolean) {
                _state.value = _state.value.copy(isPlaying = isPlaying)
            }

            override fun onPlaybackStateChanged(playbackState: Int) {
                val buffering = playbackState == Player.STATE_BUFFERING
                val ready = playbackState == Player.STATE_READY
                _state.value = _state.value.copy(
                    isBuffering = buffering,
                    hasError = if (ready) false else _state.value.hasError,
                    durationMs = player.duration.takeIf { it != C.TIME_UNSET } ?: 0L
                )
            }

            override fun onVideoSizeChanged(videoSize: VideoSize) {
                _state.value = _state.value.copy(
                    videoWidth = videoSize.width,
                    videoHeight = videoSize.height
                )
            }

            override fun onPlayerError(error: PlaybackException) {
                val httpCode = findHttpStatusCode(error.cause)
                Log.w(
                    TAG,
                    "Playback failed (stage=$retryStage, http=$httpCode) for $currentStreamUrl: ${error.errorCodeName}"
                )

                if (currentStreamUrl.isBlank()) {
                    emitTerminalError(httpCode, error)
                    return
                }

                when (retryStage) {
                    0 -> {
                        // Retry direct stream with alternate VLC/IPTV User-Agent
                        retryStage = 1
                        val altUa = if (currentUserAgent == VLC_FALLBACK_UA) DEFAULT_BROWSER_UA else VLC_FALLBACK_UA
                        applyHeaders(userAgent = altUa, referrer = currentReferrer)
                        prepareStreamInternal(
                            playUrl = currentStreamUrl,
                            sourceHintUrl = currentStreamUrl,
                            autoPlay = true,
                            resumeMs = currentResumeMs
                        )
                    }

                    1 -> {
                        // Retry via Cloudflare worker proxy while preserving MIME hint from original URL
                        retryStage = 2
                        applyHeaders(userAgent = currentUserAgent ?: DEFAULT_BROWSER_UA, referrer = currentReferrer)
                        val proxied = if (currentStreamUrl.startsWith(M3uRepository.PROXY_URL)) {
                            currentStreamUrl
                        } else {
                            "${M3uRepository.PROXY_URL}?url=${Uri.encode(currentStreamUrl)}"
                        }
                        prepareStreamInternal(
                            playUrl = proxied,
                            sourceHintUrl = currentStreamUrl,
                            autoPlay = true,
                            resumeMs = currentResumeMs
                        )
                    }

                    else -> {
                        emitTerminalError(httpCode, error)
                    }
                }
            }
        })
    }

    private fun findHttpStatusCode(cause: Throwable?): Int? {
        var cur = cause
        var depth = 0
        while (cur != null && depth < 6) {
            if (cur is HttpDataSource.InvalidResponseCodeException) {
                return cur.responseCode
            }
            cur = cur.cause
            depth++
        }
        return null
    }

    private fun emitTerminalError(httpCode: Int?, error: PlaybackException?) {
        val message = when (httpCode) {
            401 -> "Stream unauthorized (HTTP 401)"
            403 -> "Stream access denied (HTTP 403)"
            404, 410 -> "Stream feed not found (HTTP $httpCode)"
            451 -> "Stream geo-blocked (HTTP 451)"
            else -> error?.localizedMessage ?: "Stream unavailable"
        }
        _state.value = _state.value.copy(
            isBuffering = false,
            isPlaying = false,
            hasError = true,
            errorMessage = message
        )
    }

    fun attachTextureView(textureView: TextureView?) {
        attachedTextureView = textureView
        player.setVideoTextureView(textureView)
    }

    suspend fun isChannelPlayable(
        url: String,
        userAgent: String? = null,
        referrer: String? = null
    ): Boolean = withContext(Dispatchers.IO) {
        if (url.isBlank()) return@withContext false
        val primaryUa = userAgent?.takeIf { it.isNotBlank() } ?: DEFAULT_BROWSER_UA
        val code1 = probeHttpStatus(url, primaryUa, referrer)
        if (code1 != null && code1 in 200..299) return@withContext true
        if (code1 == 401 || code1 == 403 || code1 == 451) {
            val altUa = if (primaryUa == VLC_FALLBACK_UA) DEFAULT_BROWSER_UA else VLC_FALLBACK_UA
            val code2 = probeHttpStatus(url, altUa, referrer)
            if (code2 != null && code2 in 200..299) return@withContext true
        }
        false
    }

    fun playStream(
        url: String,
        autoPlay: Boolean,
        resumeMs: Long = 0L,
        userAgent: String? = null,
        referrer: String? = null
    ) {
        preflightJob?.cancel()
        val trimmedUrl = url.trim()
        currentStreamUrl = trimmedUrl
        currentUserAgent = userAgent?.takeIf { it.isNotBlank() }
        currentReferrer = referrer?.takeIf { it.isNotBlank() }
        currentAutoPlay = autoPlay
        currentResumeMs = resumeMs
        retryStage = 0

        player.stop()
        player.clearMediaItems()

        _state.value = _state.value.copy(
            hasError = false,
            errorMessage = null,
            isBuffering = true,
            isPlaying = false,
            currentPositionMs = resumeMs,
            durationMs = 0L
        )

        if (trimmedUrl.isBlank()) {
            emitTerminalError(404, null)
            return
        }

        preflightJob = scope.launch {
            val outcome = withContext(Dispatchers.IO) {
                resolvePlayableAttempt(
                    url = trimmedUrl,
                    userAgent = currentUserAgent,
                    referrer = currentReferrer
                )
            }
            if (currentStreamUrl != trimmedUrl) return@launch

            when (outcome) {
                is PreflightOutcome.Playable -> {
                    retryStage = outcome.stage
                    applyHeaders(
                        userAgent = outcome.userAgent,
                        referrer = outcome.referrer
                    )
                    prepareStreamInternal(
                        playUrl = outcome.playUrl,
                        sourceHintUrl = trimmedUrl,
                        autoPlay = autoPlay,
                        resumeMs = resumeMs
                    )
                }

                is PreflightOutcome.Denied -> {
                    Log.w(TAG, "Preflight denied (HTTP ${outcome.httpCode}) for $trimmedUrl")
                    emitTerminalError(outcome.httpCode, null)
                }

                PreflightOutcome.FallbackDirect -> {
                    retryStage = 0
                    applyHeaders(
                        userAgent = currentUserAgent ?: DEFAULT_BROWSER_UA,
                        referrer = currentReferrer
                    )
                    prepareStreamInternal(
                        playUrl = trimmedUrl,
                        sourceHintUrl = trimmedUrl,
                        autoPlay = autoPlay,
                        resumeMs = resumeMs
                    )
                }
            }
        }
    }

    private fun resolvePlayableAttempt(
        url: String,
        userAgent: String?,
        referrer: String?
    ): PreflightOutcome {
        val primaryUa = userAgent ?: DEFAULT_BROWSER_UA
        val code1 = probeHttpStatus(url, primaryUa, referrer)
        if (code1 != null && code1 in 200..299) {
            return PreflightOutcome.Playable(url, primaryUa, referrer, stage = 0)
        }

        if (code1 == 401 || code1 == 403 || code1 == 405 || code1 == 412 || code1 == 451) {
            val altUa = if (primaryUa == VLC_FALLBACK_UA) DEFAULT_BROWSER_UA else VLC_FALLBACK_UA
            val code2 = probeHttpStatus(url, altUa, referrer)
            if (code2 != null && code2 in 200..299) {
                return PreflightOutcome.Playable(url, altUa, referrer, stage = 1)
            }

            if (!url.startsWith(M3uRepository.PROXY_URL)) {
                val proxied = "${M3uRepository.PROXY_URL}?url=${Uri.encode(url)}"
                val code3 = probeHttpStatus(proxied, primaryUa, referrer)
                if (code3 != null && code3 in 200..299) {
                    return PreflightOutcome.Playable(proxied, primaryUa, referrer, stage = 2)
                }
                return PreflightOutcome.Denied(code3 ?: code2 ?: code1)
            }
            return PreflightOutcome.Denied(code2 ?: code1)
        }

        if (code1 == 404 || code1 == 410) {
            return PreflightOutcome.Denied(code1)
        }

        return PreflightOutcome.FallbackDirect
    }

    private fun probeHttpStatus(
        url: String,
        userAgent: String,
        referrer: String?
    ): Int? {
        return try {
            val builder = Request.Builder()
                .url(url)
                .get()
                .header("User-Agent", userAgent)
                .header("Accept", "*/*")
                .header("Accept-Language", "en-US,en;q=0.9")

            if (!referrer.isNullOrBlank()) {
                builder.header("Referer", referrer)
                try {
                    val parsed = Uri.parse(referrer)
                    if (!parsed.scheme.isNullOrBlank() && !parsed.host.isNullOrBlank()) {
                        builder.header("Origin", "${parsed.scheme}://${parsed.host}")
                    }
                } catch (_: Exception) {
                }
            }

            probeClient.newCall(builder.build()).execute().use { res ->
                res.code
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun applyHeaders(userAgent: String, referrer: String?) {
        val headers = mutableMapOf(
            "Accept" to "*/*",
            "Accept-Language" to "en-US,en;q=0.9"
        )
        if (!referrer.isNullOrBlank()) {
            headers["Referer"] = referrer
            try {
                val parsed = Uri.parse(referrer)
                if (!parsed.scheme.isNullOrBlank() && !parsed.host.isNullOrBlank()) {
                    headers["Origin"] = "${parsed.scheme}://${parsed.host}"
                }
            } catch (_: Exception) {
            }
        }
        httpFactory.setUserAgent(userAgent)
        httpFactory.setDefaultRequestProperties(headers)
    }

    private fun prepareStreamInternal(
        playUrl: String,
        sourceHintUrl: String,
        autoPlay: Boolean,
        resumeMs: Long = 0L
    ) {
        val mimeType = inferMimeType(sourceHintUrl)
        val itemBuilder = MediaItem.Builder().setUri(playUrl)
        if (mimeType != null) itemBuilder.setMimeType(mimeType)

        player.setMediaItem(itemBuilder.build())
        if (resumeMs > 0L) {
            player.seekTo(resumeMs)
        }
        player.playWhenReady = autoPlay
        player.prepare()
    }

    private fun inferMimeType(url: String): String? {
        val lower = url.lowercase()
        val cleanPath = lower.substringBefore('?')
        return when {
            cleanPath.endsWith(".m3u8") || lower.contains(".m3u8") -> MimeTypes.APPLICATION_M3U8
            cleanPath.endsWith(".mpd") || lower.contains(".mpd") -> MimeTypes.APPLICATION_MPD
            cleanPath.endsWith(".mp4") -> MimeTypes.VIDEO_MP4
            cleanPath.endsWith(".mkv") -> MimeTypes.VIDEO_MATROSKA
            cleanPath.endsWith(".ts") -> MimeTypes.APPLICATION_M3U8
            else -> null
        }
    }

    fun pollProgress() {
        val pos = player.currentPosition.coerceAtLeast(0L)
        val dur = player.duration.takeIf { it != C.TIME_UNSET && it > 0L } ?: 0L
        val buf = player.bufferedPosition.coerceAtLeast(0L)
        _state.value = _state.value.copy(
            currentPositionMs = pos,
            durationMs = dur,
            bufferedPositionMs = buf
        )
    }

    fun togglePlayPause() {
        if (player.isPlaying) player.pause() else player.play()
    }

    fun pause() {
        player.pause()
    }

    fun stop() {
        preflightJob?.cancel()
        player.stop()
        player.clearMediaItems()
        _state.value = _state.value.copy(
            isPlaying = false,
            isBuffering = false
        )
    }

    fun play() {
        player.play()
    }

    fun seekBy(deltaMs: Long) {
        val dur = player.duration.takeIf { it != C.TIME_UNSET } ?: Long.MAX_VALUE
        val target = (player.currentPosition + deltaMs).coerceIn(0L, dur)
        player.seekTo(target)
    }

    fun seekTo(positionMs: Long) {
        player.seekTo(positionMs.coerceAtLeast(0L))
    }

    fun setPlaybackSpeed(speed: Float) {
        player.setPlaybackSpeed(speed)
        _state.value = _state.value.copy(playbackSpeed = speed)
    }

    fun toggleMute() {
        val nextMuted = !_state.value.isMuted
        player.volume = if (nextMuted) 0f else 1f
        _state.value = _state.value.copy(isMuted = nextMuted)
    }

    fun setLowDataMode(enabled: Boolean) {
        isLowData = enabled
        trackSelector.parameters = trackSelector.buildUponParameters()
            .apply {
                if (enabled) {
                    setMaxVideoSize(854, 480)
                    setMaxVideoBitrate(850_000)
                } else {
                    clearVideoSizeConstraints()
                    setMaxVideoBitrate(Int.MAX_VALUE)
                }
            }
            .build()
    }

    fun captureCurrentFrame(): Bitmap? {
        return try {
            attachedTextureView?.getBitmap()
        } catch (e: Exception) {
            Log.w(TAG, "Frame capture unavailable: ${e.message}")
            null
        }
    }

    fun release() {
        preflightJob?.cancel()
        scope.cancel()
        player.setVideoTextureView(null)
        attachedTextureView = null
        player.release()
    }
}
