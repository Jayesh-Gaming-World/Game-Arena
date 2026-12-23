package com.minibasketball.game

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

data class LeaderboardRow(
    val rank: Int,
    val playerName: String,
    val score: Int,
    val platform: String,
)

class ApiClient(private val baseUrl: String) {
    fun health(): Boolean {
        val connection = open("GET", "/health")
        return try {
            connection.responseCode in 200..299
        } finally {
            connection.disconnect()
        }
    }

    fun submitScore(
        playerName: String,
        score: Int,
        shotsMade: Int,
        shotsTaken: Int,
    ) {
        val payload = JSONObject()
            .put("player_name", playerName)
            .put("score", score)
            .put("platform", "android")
            .put("shots_made", shotsMade)
            .put("shots_taken", shotsTaken)
        val connection = open("POST", "/api/scores")
        try {
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            OutputStreamWriter(connection.outputStream).use { writer ->
                writer.write(payload.toString())
            }
            if (connection.responseCode !in 200..299) {
                throw IllegalStateException("Score submit failed: ${connection.responseCode}")
            }
        } finally {
            connection.disconnect()
        }
    }

    fun leaderboard(limit: Int = 10): List<LeaderboardRow> {
        val connection = open("GET", "/api/leaderboard?limit=$limit")
        try {
            if (connection.responseCode !in 200..299) {
                throw IllegalStateException("Leaderboard failed: ${connection.responseCode}")
            }
            val body = connection.inputStream.bufferedReader().use(BufferedReader::readText)
            val array = JSONArray(body)
            return buildList {
                for (index in 0 until array.length()) {
                    val item = array.getJSONObject(index)
                    add(
                        LeaderboardRow(
                            rank = item.getInt("rank"),
                            playerName = item.getString("player_name"),
                            score = item.getInt("score"),
                            platform = item.getString("platform"),
                        ),
                    )
                }
            }
        } finally {
            connection.disconnect()
        }
    }

    private fun open(method: String, path: String): HttpURLConnection {
        val url = URL(baseUrl.trimEnd('/') + path)
        return (url.openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 4000
            readTimeout = 4000
        }
    }
}
