package com.minibasketball.game

import android.os.Bundle
import android.view.MotionEvent
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import kotlin.concurrent.thread

class MainActivity : AppCompatActivity() {
    private lateinit var gameView: GameView
    private lateinit var nameInput: EditText
    private lateinit var apiInput: EditText
    private lateinit var statusText: TextView
    private lateinit var leaderboardText: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        gameView = findViewById(R.id.gameView)
        nameInput = findViewById(R.id.nameInput)
        apiInput = findViewById(R.id.apiInput)
        statusText = findViewById(R.id.statusText)
        leaderboardText = findViewById(R.id.leaderboardText)

        val prefs = getSharedPreferences("mini-basketball", MODE_PRIVATE)
        nameInput.setText(prefs.getString("player_name", ""))
        apiInput.setText(prefs.getString("api_base", BuildConfig.DEFAULT_API_BASE))

        bindHold(findViewById(R.id.leftButton), gameView::setMoveLeft)
        bindHold(findViewById(R.id.rightButton), gameView::setMoveRight)
        bindHold(findViewById(R.id.jumpButton), gameView::setJump)
        bindHold(findViewById(R.id.shootButton), gameView::setShoot)

        findViewById<Button>(R.id.startButton).setOnClickListener {
            persistInputs()
            gameView.startGame()
            gameView.requestFocus()
            statusText.text = "Game on"
        }

        gameView.onGameOver = { result ->
            runOnUiThread {
                statusText.text = "Saving score ${result.score}…"
            }
            submitResult(result)
        }

        refreshBoard()
    }

    private fun bindHold(button: Button, setter: (Boolean) -> Unit) {
        button.setOnTouchListener { _, event ->
            when (event.action) {
                MotionEvent.ACTION_DOWN -> setter(true)
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> setter(false)
            }
            true
        }
    }

    private fun persistInputs() {
        getSharedPreferences("mini-basketball", MODE_PRIVATE).edit()
            .putString("player_name", playerName())
            .putString("api_base", apiBase())
            .apply()
    }

    private fun playerName(): String {
        val raw = nameInput.text?.toString()?.trim().orEmpty()
        return raw.ifBlank { "Player" }.take(24)
    }

    private fun apiBase(): String {
        val raw = apiInput.text?.toString()?.trim().orEmpty()
        return raw.ifBlank { BuildConfig.DEFAULT_API_BASE }
    }

    private fun submitResult(result: GameView.Result) {
        thread {
            try {
                ApiClient(apiBase()).submitScore(
                    playerName = playerName(),
                    score = result.score,
                    shotsMade = result.shotsMade,
                    shotsTaken = result.shotsTaken,
                )
                runOnUiThread { statusText.text = "Score saved: ${result.score}" }
                refreshBoard()
            } catch (error: Exception) {
                runOnUiThread { statusText.text = "Could not save score. Check the API URL." }
            }
        }
    }

    private fun refreshBoard() {
        thread {
            try {
                val client = ApiClient(apiBase())
                val healthy = client.health()
                val rows = if (healthy) client.leaderboard() else emptyList()
                val text = if (rows.isEmpty()) {
                    "No scores yet."
                } else {
                    rows.joinToString("\n") { "${it.rank}. ${it.playerName} — ${it.score} (${it.platform})" }
                }
                runOnUiThread {
                    leaderboardText.text = text
                    if (statusText.text == "Ready") {
                        statusText.text = if (healthy) "API connected" else "API offline"
                    }
                }
            } catch (error: Exception) {
                runOnUiThread {
                    leaderboardText.text = "Leaderboard unavailable."
                    if (statusText.text == "Ready") {
                        statusText.text = "API offline — local play only"
                    }
                }
            }
        }
    }
}
