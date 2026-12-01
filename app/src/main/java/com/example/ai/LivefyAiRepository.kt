package com.example.ai

import android.graphics.Bitmap
import android.util.Log
import com.example.model.Channel
import com.google.firebase.Firebase
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.Schema
import com.google.firebase.ai.type.content
import com.google.firebase.ai.type.generationConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.withTimeout
import org.json.JSONObject

private const val TAG = "LivefyAiRepository"

data class AiChannelSearchResult(
    val summary: String,
    val matchedNames: List<String>
)

class LivefyAiRepository {

    private val searchSchema = Schema.obj(
        properties = mapOf(
            "summary" to Schema.string(description = "Brief 1-sentence recommendation summary in English."),
            "matchedChannels" to Schema.array(
                items = Schema.string(description = "Exact channel name from the catalog."),
                description = "Up to 12 most relevant channel names matching the user query."
            )
        )
    )

    // Low-latency model for fast channel discovery & intent search
    private val fastSearchModel by lazy {
        Firebase.ai.generativeModel(
            modelName = "gemini-3.1-flash-lite",
            generationConfig = generationConfig {
                responseMimeType = "application/json"
                responseSchema = searchSchema
                temperature = 0.2f
            }
        )
    }

    // Video understanding model for live frame & stream content analysis
    private val videoAnalyzerModel by lazy {
        Firebase.ai.generativeModel(
            modelName = "gemini-4-neon",
            generationConfig = generationConfig {
                temperature = 0.4f
            }
        )
    }

    suspend fun searchChannelsWithAi(
        query: String,
        catalog: List<Channel>
    ): AiChannelSearchResult {
        val compactCatalog = catalog
            .distinctBy { it.name }
            .take(240)
            .joinToString("\n") { "${it.name} [${it.group}${if (it.isMovie) ", Movie" else ""}]" }

        val prompt = """
            You are an international IPTV channel finder.
            User query: "$query"
            Match the user's intent (sport, news, language, genre, kids, movies, channel name) against this catalog and return exact channel names from the catalog only.

            Catalog:
            $compactCatalog
        """.trimIndent()

        return try {
            val response = withTimeout(45_000L) {
                fastSearchModel.generateContent(prompt)
            }
            val rawJson = response.text ?: throw IllegalStateException("AI returned an empty response.")
            val json = JSONObject(rawJson)
            val summary = json.optString("summary", "Top matching channels")
            val array = json.optJSONArray("matchedChannels")
            val names = buildList {
                if (array != null) {
                    for (i in 0 until array.length()) {
                        val name = array.optString(i).trim()
                        if (name.isNotEmpty()) add(name)
                    }
                }
            }
            AiChannelSearchResult(summary = summary, matchedNames = names)
        } catch (e: TimeoutCancellationException) {
            Log.e(TAG, "AI channel search timed out", e)
            throw IllegalStateException("AI search timed out. Please try again.")
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "AI channel search failed", e)
            throw e
        }
    }

    fun analyzeVideoContentStream(
        capturedFrame: Bitmap?,
        channel: Channel?,
        userQuestion: String?
    ): Flow<String> = flow {
        val channelName = channel?.name ?: "Live Stream"
        val channelGroup = channel?.group ?: "TV"
        val mediaType = if (channel?.isMovie == true) "Movie / VOD" else "Live TV Broadcast"

        val instruction = if (userQuestion.isNullOrBlank()) {
            """
            Analyze this live video frame from "$channelName" ($mediaType, Category: $channelGroup).
            Provide a concise, well-structured English summary covering:
            1. What is currently happening on screen (teams/scoreboard, scene, presenter, or topic).
            2. Broadcast/genre context and key visual details.
            3. Helpful viewer insight or quick context.
            Keep the response crisp and scannable.
            """.trimIndent()
        } else {
            """
            You are analyzing a live frame from "$channelName" ($mediaType, Category: $channelGroup).
            Answer the viewer's question clearly in English based on the visual frame and broadcast context:
            Question: $userQuestion
            """.trimIndent()
        }

        val scaledBitmap = capturedFrame?.let { scaleBitmapSafely(it, maxDimension = 960) }
        val inputContent = content {
            if (scaledBitmap != null) {
                image(scaledBitmap)
            }
            text(instruction)
        }

        val accumulated = StringBuilder()
        try {
            withTimeout(60_000L) {
                videoAnalyzerModel.generateContentStream(inputContent).collect { chunk ->
                    val chunkText = chunk.text.orEmpty()
                    if (chunkText.isNotEmpty()) {
                        accumulated.append(chunkText)
                        emit(accumulated.toString())
                    }
                }
            }
            if (accumulated.isBlank()) {
                throw IllegalStateException("Video analyzer returned an empty response.")
            }
        } catch (e: TimeoutCancellationException) {
            Log.e(TAG, "Video analysis timed out", e)
            throw IllegalStateException("Video analysis timed out after 60 seconds. Please retry.")
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "Video analysis failed", e)
            throw e
        }
    }

    private fun scaleBitmapSafely(bitmap: Bitmap, maxDimension: Int): Bitmap {
        val width = bitmap.width
        val height = bitmap.height
        if (width <= maxDimension && height <= maxDimension) return bitmap
        val ratio = width.toFloat() / height.toFloat()
        val targetWidth: Int
        val targetHeight: Int
        if (width >= height) {
            targetWidth = maxDimension
            targetHeight = (maxDimension / ratio).toInt().coerceAtLeast(1)
        } else {
            targetHeight = maxDimension
            targetWidth = (maxDimension * ratio).toInt().coerceAtLeast(1)
        }
        return Bitmap.createScaledBitmap(bitmap, targetWidth, targetHeight, true)
    }
}
