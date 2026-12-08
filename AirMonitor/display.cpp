#include "display.h"

#include "screens.h"
#include "data.h"
#include "relays.h"
#include "uart.h"

TFT_eSPI tft = TFT_eSPI();

Screen currentScreen = HOME_SCREEN;

// Which item on the current screen is highlighted
static int focusIndex = 0;

// What the home screen last drew, so it only redraws on a change
static int drawnAQI = -2;
static String drawnMode = "";

// Relay states last drawn on the MANUAL screen
static bool drawnFan = false;
static bool drawnMist = false;

// ======================================
// Selectable items on each screen
// ======================================
//
// HOME    : 0 = mode box,  1 = settings gear (opens STATS)
// MANUAL  : 0 = back,      1 = fan,         2 = mist
// STATUS  : 0 = back,      1 = current,     2 = predictive, 3 = raw
// Detail pages have no items: SELECT or LEFT goes back to STATUS.

static int itemCount(Screen s)
{
    switch (s)
    {
    case HOME_SCREEN:   return 2;
    case MANUAL_SCREEN: return 3;
    case STATUS_SCREEN: return 4;
    default:            return 0;
    }
}

static int defaultFocus(Screen s)
{
    switch (s)
    {
    case MANUAL_SCREEN: return 1;   // fan
    case STATUS_SCREEN: return 1;   // current
    default:            return 0;
    }
}

static bool isDetailScreen(Screen s)
{
    return s == CURRENT_SCREEN || s == PREDICTIVE_SCREEN || s == RAW_SCREEN;
}

// ======================================

// Re-initialise the TFT and redraw the current screen (after a power glitch)
void recoverDisplay()
{
    tft.init();
    tft.setRotation(3);
    tft.fillScreen(TFT_BLACK);
    showScreen(currentScreen);
}

void initDisplay()
{
    tft.init();

    tft.setRotation(3);

    tft.fillScreen(TFT_BLACK);
}

// ======================================
// Drawing
// ======================================

static void drawCurrent()
{
    switch (currentScreen)
    {
    case HOME_SCREEN:
        drawScreen_1();
        drawnAQI = AQI;
        drawnMode = DeviceMode;
        break;
    case MANUAL_SCREEN:
        drawScreen_2();
        drawnFan = FanState;
        drawnMist = MistState;
        break;
    case STATUS_SCREEN:     drawScreen_3();         break;
    case CURRENT_SCREEN:    drawCurrentReadings();  break;
    case PREDICTIVE_SCREEN: drawPredictive();       break;
    case RAW_SCREEN:        drawRawReadings();      break;
    }

    if (itemCount(currentScreen) > 0)
        drawFocus(currentScreen, focusIndex, true);
}

static void moveFocus(int newIndex)
{
    drawFocus(currentScreen, focusIndex, false);
    focusIndex = newIndex;
    drawFocus(currentScreen, focusIndex, true);
}

void showScreen(Screen screen)
{
    currentScreen = screen;
    focusIndex = defaultFocus(screen);
    drawCurrent();
}

void showHomeScreen()   { showScreen(HOME_SCREEN); }
void showManualScreen() { showScreen(MANUAL_SCREEN); }
void showStatusScreen() { showScreen(STATUS_SCREEN); }

// Return to STATUS with the item we came from still highlighted
static void backToStatus(int item)
{
    currentScreen = STATUS_SCREEN;
    focusIndex = item;
    drawCurrent();
}

// ======================================
// Live data refresh
// ======================================

void refreshDisplay()
{
    if (!DataChanged)
        return;

    DataChanged = false;

    switch (currentScreen)
    {
    case HOME_SCREEN:
        if (AQI != drawnAQI || DeviceMode != drawnMode)
            drawCurrent();
        break;

    case MANUAL_SCREEN:
        // ESP1 may have switched a relay; redraw only the two rows
        if (FanState != drawnFan || MistState != drawnMist)
        {
            drawManualRows();
            drawnFan = FanState;
            drawnMist = MistState;
        }
        break;

    case CURRENT_SCREEN:
    case RAW_SCREEN:
        drawCurrent();
        break;

    default:
        break;
    }
}

// ======================================
// Navigation
// ======================================

void navUp()
{
    int n = itemCount(currentScreen);
    if (n == 0)
        return;

    moveFocus((focusIndex + n - 1) % n);
}

void navDown()
{
    int n = itemCount(currentScreen);
    if (n == 0)
        return;

    moveFocus((focusIndex + 1) % n);
}

// LEFT / RIGHT cycle HOME -> MANUAL -> STATUS -> HOME
void navLeft()
{
    switch (currentScreen)
    {
    case HOME_SCREEN:       showScreen(STATUS_SCREEN);  break;
    case MANUAL_SCREEN:     showScreen(HOME_SCREEN);    break;
    case STATUS_SCREEN:     showScreen(MANUAL_SCREEN);  break;
    case CURRENT_SCREEN:    backToStatus(1);            break;
    case PREDICTIVE_SCREEN: backToStatus(2);            break;
    case RAW_SCREEN:        backToStatus(3);            break;
    }
}

void navRight()
{
    if (isDetailScreen(currentScreen))
        return;

    switch (currentScreen)
    {
    case HOME_SCREEN:   showScreen(MANUAL_SCREEN);  break;
    case MANUAL_SCREEN: showScreen(STATUS_SCREEN);  break;
    case STATUS_SCREEN: showScreen(HOME_SCREEN);    break;
    default: break;
    }
}

// SMART -> ECO -> POWER -> SMART
static String nextMode(const String &mode)
{
    if (mode == "SMART") return "ECO";
    if (mode == "ECO")   return "POWER";
    return "SMART";
}

void navSelect()
{
    switch (currentScreen)
    {
    case HOME_SCREEN:
        if (focusIndex == 0)
        {
            // Step to the next mode and tell ESP1 (it syncs it to Firebase)
            DeviceMode = nextMode(DeviceMode);
            sendModeToESP1(DeviceMode);
            drawCurrent();
        }
        else
        {
            showScreen(STATUS_SCREEN);
        }
        break;

    case MANUAL_SCREEN:
        if (focusIndex == 0)
        {
            showScreen(HOME_SCREEN);
        }
        else
        {
            if (focusIndex == 1)
                toggleFan();
            else
                toggleMist();

            sendRelayStateToESP1();
            drawManualRows();
            drawnFan = FanState;
            drawnMist = MistState;
            drawFocus(currentScreen, focusIndex, true);
        }
        break;

    case STATUS_SCREEN:
        if (focusIndex == 0)
            showScreen(HOME_SCREEN);
        else if (focusIndex == 1)
            showScreen(CURRENT_SCREEN);
        else if (focusIndex == 2)
            showScreen(PREDICTIVE_SCREEN);
        else
            showScreen(RAW_SCREEN);
        break;

    case CURRENT_SCREEN:    backToStatus(1); break;
    case PREDICTIVE_SCREEN: backToStatus(2); break;
    case RAW_SCREEN:        backToStatus(3); break;
    }
}
