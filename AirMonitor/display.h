#ifndef DISPLAY_H
#define DISPLAY_H

#include <TFT_eSPI.h>

// Global TFT object
extern TFT_eSPI tft;

// ===============================
// Screens
// ===============================

enum Screen
{
    HOME_SCREEN,        // main screens: LEFT / RIGHT cycles through these
    MANUAL_SCREEN,
    STATUS_SCREEN,

    CURRENT_SCREEN,     // detail pages opened from STATUS_SCREEN
    PREDICTIVE_SCREEN,
    RAW_SCREEN
};

// ===============================
// Display
// ===============================

void initDisplay();
void recoverDisplay();

void showScreen(Screen screen);
void showHomeScreen();
void showManualScreen();
void showStatusScreen();

// Redraw the current screen if new data from ESP1 changed what it shows
void refreshDisplay();

// ===============================
// Navigation (called by buttons)
// ===============================

void navUp();
void navDown();
void navLeft();
void navRight();
void navSelect();

#endif
