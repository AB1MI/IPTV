package com.example.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val LivefyDarkColorScheme = darkColorScheme(
    primary = BroadcastCrimson,
    onPrimary = Color.White,
    primaryContainer = Color(0xFF42060B),
    onPrimaryContainer = Color(0xFFFFDAD6),
    secondary = ElectricCyan,
    onSecondary = Color(0xFF04101C),
    secondaryContainer = Color(0xFF0A2A3B),
    onSecondaryContainer = Color(0xFFB3F4FF),
    tertiary = LiveEmerald,
    onTertiary = Color(0xFF041A10),
    background = ObsidianBg,
    onBackground = TextPrimary,
    surface = ElevatedSlate,
    onSurface = TextPrimary,
    surfaceVariant = CardSlate,
    onSurfaceVariant = TextMuted,
    outline = CardBorder,
    error = BroadcastCrimson,
    onError = Color.White
)

@Composable
fun LivefyIptvTheme(
    content: @Composable () -> Unit
) {
    MaterialTheme(
        colorScheme = LivefyDarkColorScheme,
        typography = LivefyTypography,
        content = content
    )
}
