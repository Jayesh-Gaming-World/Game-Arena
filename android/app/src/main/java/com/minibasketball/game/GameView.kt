package com.minibasketball.game

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.SystemClock
import android.util.AttributeSet
import android.view.KeyEvent
import android.view.View
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

class GameView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : View(context, attrs) {

    data class Result(val score: Int, val shotsMade: Int, val shotsTaken: Int)

    var onGameOver: ((Result) -> Unit)? = null

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private var lastFrame = 0L
    private var runningLoop = false

    private var state = "menu"
    private var timeLeft = 60f
    private var score = 0
    private var shotsMade = 0
    private var shotsTaken = 0
    private var message = ""
    private var messageTimer = 0f
    private var hoopFlash = 0f
    private var charge = 0f
    private var charging = false

    private var left = false
    private var right = false
    private var jump = false
    private var shootHeld = false

    private var playerX = 180f
    private var playerY = GROUND
    private var playerVy = 0f
    private var facing = 1
    private var onGround = true
    private var holding = true

    private var ballX = 196f
    private var ballY = GROUND - 28f
    private var ballVx = 0f
    private var ballVy = 0f
    private var ballLive = false
    private var ballScored = false
    private var resetAt = 0L

    private val frameCallback = object : Runnable {
        override fun run() {
            if (!runningLoop) return
            val now = SystemClock.uptimeMillis()
            val dt = if (lastFrame == 0L) 0.016f else min(0.033f, (now - lastFrame) / 1000f)
            lastFrame = now
            update(dt, now)
            invalidate()
            postOnAnimation(this)
        }
    }

    init {
        isFocusable = true
        isFocusableInTouchMode = true
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        runningLoop = true
        lastFrame = 0L
        postOnAnimation(frameCallback)
    }

    override fun onDetachedFromWindow() {
        runningLoop = false
        super.onDetachedFromWindow()
    }

    fun startGame() {
        state = "playing"
        timeLeft = 60f
        score = 0
        shotsMade = 0
        shotsTaken = 0
        message = ""
        playerX = 180f
        playerY = GROUND
        playerVy = 0f
        facing = 1
        onGround = true
        holding = true
        resetBall()
        charging = false
        charge = 0f
    }

    fun setMoveLeft(pressed: Boolean) {
        left = pressed
    }

    fun setMoveRight(pressed: Boolean) {
        right = pressed
    }

    fun setJump(pressed: Boolean) {
        jump = pressed
    }

    fun setShoot(pressed: Boolean) {
        shootHeld = pressed
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        when (keyCode) {
            KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_A -> left = true
            KeyEvent.KEYCODE_DPAD_RIGHT, KeyEvent.KEYCODE_D -> right = true
            KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_W -> jump = true
            KeyEvent.KEYCODE_SPACE, KeyEvent.KEYCODE_DPAD_CENTER -> shootHeld = true
            else -> return super.onKeyDown(keyCode, event)
        }
        return true
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent?): Boolean {
        when (keyCode) {
            KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_A -> left = false
            KeyEvent.KEYCODE_DPAD_RIGHT, KeyEvent.KEYCODE_D -> right = false
            KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_W -> jump = false
            KeyEvent.KEYCODE_SPACE, KeyEvent.KEYCODE_DPAD_CENTER -> shootHeld = false
            else -> return super.onKeyUp(keyCode, event)
        }
        return true
    }

    private fun update(dt: Float, now: Long) {
        if (state != "playing") return

        timeLeft -= dt
        if (timeLeft <= 0f) {
            timeLeft = 0f
            state = "over"
            onGameOver?.invoke(Result(score, shotsMade, shotsTaken))
            return
        }

        if (messageTimer > 0f) messageTimer -= dt
        if (hoopFlash > 0f) hoopFlash -= dt

        val move = (if (right) 1 else 0) - (if (left) 1 else 0)
        if (move != 0) facing = move
        if (jump && onGround) {
            playerVy = -620f
            onGround = false
        }

        playerVy += GRAVITY * dt
        playerX = clamp(playerX + move * 280f * dt, 48f, WORLD_W - 80f)
        playerY += playerVy * dt
        if (playerY >= GROUND) {
            playerY = GROUND
            playerVy = 0f
            onGround = true
        }

        if (shootHeld && holding) {
            charging = true
            charge = ((sin(now / 180.0) + 1.0) / 2.0).toFloat()
        } else if (charging) {
            releaseShot()
        }

        if (holding) {
            ballX = playerX + facing * 16f
            ballY = playerY - 28f + (sin(now / 120.0) * 3.0).toFloat()
        } else if (ballLive) {
            val previousY = ballY
            ballVy += GRAVITY * dt
            ballX += ballVx * dt
            ballY += ballVy * dt

            val rimLeft = HOOP_X - HOOP_RIM
            val rimRight = HOOP_X + HOOP_RIM
            if (
                !ballScored &&
                ballVy > 0f &&
                previousY < HOOP_Y &&
                ballY >= HOOP_Y &&
                ballX > rimLeft + 6f &&
                ballX < rimRight - 6f
            ) {
                ballScored = true
                val points = if (playerX < THREE_LINE) 3 else 2
                score += points
                shotsMade += 1
                hoopFlash = 0.45f
                message = if (points == 3) "Three!" else "Bucket!"
                messageTimer = 0.8f
            }

            val hitLeft = hypot(ballX - rimLeft, ballY - HOOP_Y) < 12f
            val hitRight = hypot(ballX - rimRight, ballY - HOOP_Y) < 12f
            if ((hitLeft || hitRight) && !ballScored) {
                ballVy = -abs(ballVy) * 0.45f
                ballVx *= -0.35f
            }

            if (ballX > HOOP_X + 18f && ballX < HOOP_X + 34f && ballY < HOOP_Y + 70f && ballY > HOOP_Y - 80f) {
                ballVx = -abs(ballVx) * 0.55f
            }

            if (ballY > GROUND - 10f) {
                ballY = GROUND - 10f
                ballVy *= -0.45f
                ballVx *= 0.72f
                if (abs(ballVy) < 80f) {
                    ballLive = false
                    resetAt = now + 280
                }
            }

            if (ballX < -20f || ballX > WORLD_W + 20f) {
                ballLive = false
                resetBall()
            }
        } else if (resetAt != 0L && now >= resetAt && !holding) {
            resetBall()
            resetAt = 0L
        }
    }

    private fun releaseShot() {
        if (!holding || ballLive || state != "playing") {
            charging = false
            return
        }
        val power = clamp(charge, 0.18f, 1f)
        val dx = HOOP_X - (playerX + 10f)
        val distance = abs(dx)
        val ideal = clamp(0.38f + distance / 1400f, 0.42f, 0.92f)
        val error = power - ideal
        val flight = 0.72f + distance / 900f
        ballX = playerX + facing * 18f
        ballY = playerY - 46f
        ballVx = dx / flight + error * 90f
        ballVy = (HOOP_Y - ballY) / flight - 0.5f * GRAVITY * flight + error * 40f
        ballLive = true
        ballScored = false
        holding = false
        shotsTaken += 1
        charging = false
        charge = 0f
    }

    private fun resetBall() {
        ballX = playerX + facing * 16f
        ballY = playerY - 28f
        ballVx = 0f
        ballVy = 0f
        ballLive = false
        ballScored = false
        holding = true
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val scaleX = width / WORLD_W
        val scaleY = height / WORLD_H
        canvas.save()
        canvas.scale(scaleX, scaleY)

        paint.style = Paint.Style.FILL
        paint.color = Color.parseColor("#D0894D")
        canvas.drawRect(0f, 0f, WORLD_W, WORLD_H, paint)
        paint.color = Color.parseColor("#C4783D")
        var stripe = 0f
        while (stripe < WORLD_W) {
            canvas.drawRect(stripe, 0f, stripe + 24f, WORLD_H, paint)
            stripe += 48f
        }

        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 4f
        paint.color = Color.parseColor("#F3E2C8")
        canvas.drawRect(36f, 70f, WORLD_W - 36f, GROUND + 12f, paint)

        paint.style = Paint.Style.FILL
        paint.color = Color.parseColor("#F4EFE8")
        canvas.drawRect(HOOP_X + 26f, HOOP_Y - 78f, HOOP_X + 36f, HOOP_Y + 18f, paint)
        paint.color = if (hoopFlash > 0f) Color.parseColor("#FFE08A") else Color.parseColor("#E25822")
        paint.strokeWidth = 5f
        paint.style = Paint.Style.STROKE
        canvas.drawLine(HOOP_X - HOOP_RIM, HOOP_Y, HOOP_X + HOOP_RIM, HOOP_Y, paint)

        paint.style = Paint.Style.FILL
        paint.color = Color.parseColor("#1F4E79")
        canvas.drawRect(playerX - 14f, playerY - 46f, playerX + 14f, playerY - 16f, paint)
        paint.color = Color.parseColor("#F0C7A0")
        canvas.drawCircle(playerX, playerY - 56f, 12f, paint)

        paint.color = Color.parseColor("#E8772E")
        canvas.drawCircle(ballX, ballY, 10f, paint)

        paint.color = Color.parseColor("#F6EFE6")
        paint.textSize = 28f
        canvas.drawText("Score $score", 40f, 48f, paint)
        canvas.drawText("Time ${timeLeft.toInt()}s", 40f, 82f, paint)

        if (charging) {
            paint.color = Color.parseColor("#7DCE82")
            canvas.drawRect(360f, 28f, 360f + 240f * charge, 50f, paint)
        }
        if (messageTimer > 0f) {
            paint.color = Color.parseColor("#FFF4D6")
            paint.textSize = 40f
            canvas.drawText(message, 400f, 140f, paint)
        }
        if (state == "menu") {
            paint.color = Color.parseColor("#F6EFE6")
            paint.textSize = 32f
            canvas.drawText("Press Start to play", 340f, 270f, paint)
        }
        if (state == "over") {
            paint.color = Color.parseColor("#F6EFE6")
            paint.textSize = 36f
            canvas.drawText("Final score $score", 360f, 270f, paint)
        }

        canvas.restore()
    }

    private fun clamp(value: Float, minValue: Float, maxValue: Float): Float {
        return max(minValue, min(maxValue, value))
    }

    companion object {
        private const val WORLD_W = 960f
        private const val WORLD_H = 540f
        private const val GROUND = 468f
        private const val GRAVITY = 1650f
        private const val HOOP_X = 812f
        private const val HOOP_Y = 214f
        private const val HOOP_RIM = 28f
        private const val THREE_LINE = 430f
    }
}
