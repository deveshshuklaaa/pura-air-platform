#include <Arduino.h>

#include "display.h"
#include "images.h"
#include "screens.h"
#include "data.h"

// Highlight colour for the selected item
#define FOCUS_COLOR   0xFFE0   // yellow
#define MANUAL_COLOR  0xFC00   // orange (MANUAL screen accent)
#define ON_COLOR      0x07E0   // green
#define OFF_COLOR     0xF800   // red

// ==========================================================
// SCREEN 1  -  HOME
// ==========================================================
// Lopaka layout; the AQI number, AQI status and mode text now
// come from live data instead of fixed text.

void drawScreen_1(void) {
    tft.fillScreen(0x0);
    // Layer 6
    tft.drawRect(10, 10, 250, 170, 0xFFFF);
    // Layer 7
    tft.setTextColor(0x4A2);
    tft.setTextSize(3);
    tft.drawString("AQI", 204, 151);
    // Layer 9  -  AQI value
    tft.setTextColor(0xFFFF);
    tft.setTextSize(5);
    tft.setTextFont(4);
    tft.drawString(AQI < 0 ? String("--") : String(AQI), 20, 13);
    tft.setTextFont(1);
    // Space  -  mode box
    tft.drawBitmap(10, 193, image_Space_bits, 130, 36, 0xFFFF);
    // Layer 10  -  mode
    tft.setTextColor(0xFF47);
    tft.setTextSize(3);
    tft.drawString(DeviceMode, 32, 200);
    // Layer 11
    tft.drawRect(200, 193, 115, 35, 0xFFFF);
    // Layer 12
    tft.setTextColor(0xFFFF);
    tft.setTextSize(1);
    tft.drawString("Air Quality", 205, 197);
    // Layer 13
    tft.pushImage(152, 194, 35, 35, image_Layer_13_pixels);
    // Layer 13  -  AQI status. The box fits 8 characters at size 2;
    // longer names ("Satisfactory", "Very Poor") use size 1.
    tft.setTextColor(aqiStatusColor());
    if (AQI_Status.length() <= 8)
    {
        tft.setTextSize(2);
        tft.drawString(AQI_Status, 211, 209);
    }
    else
    {
        tft.setTextSize(1);
        tft.drawString(AQI_Status, 211, 213);
    }
    // Layer 14
    tft.pushImage(274, 65, 35, 35, image_Layer_14_pixels);
    // menu_settings_gear
    tft.drawBitmap(275, 14, image_menu_settings_gear_bits, 32, 32, 0xFFFF);
}

// ==========================================================
// SCREEN 2  -  MANUAL
// ==========================================================
// The fan is on a relay (on/off only), so the old single
// "fan speed" bar is replaced by FAN and MIST on/off rows.

static void drawToggleRow(int y, const char *label, bool state)
{
    tft.fillRect(25, y, 270, 34, TFT_BLACK);
    tft.drawRect(25, y, 270, 34, MANUAL_COLOR);

    tft.setTextFont(1);
    tft.setTextSize(2);

    tft.setTextColor(0xFFFF);
    tft.drawString(label, 37, y + 9);

    tft.setTextColor(state ? ON_COLOR : OFF_COLOR);
    tft.drawString(state ? "ON" : "OFF", 235, y + 9);
}

void drawManualRows()
{
    drawToggleRow(91, "FAN", FanState);
    drawToggleRow(133, "MIST", MistState);
}

void drawScreen_2(void) {
    tft.fillScreen(0x0);
    tft.setTextFont(1);
    // ch_down  -  back
    tft.drawBitmap(10, 10, image_ch_down_bits, 21, 24, 0xFFFF);
    // ArrowUpFilled
    tft.drawBitmap(251, 175, image_ArrowUpFilled_bits, 42, 45, 0xFFFF);
    // ArrowDownFilled
    tft.drawBitmap(184, 175, image_ArrowDownFilled_bits, 42, 45, 0xFFFF);
    // Layer 13 copy 1
    tft.pushImage(24, 50, 35, 35, image_Layer_13_copy_1_pixels);
    // Space copy 1
    tft.drawBitmap(23, 180, image_Space_copy_1_bits, 130, 36, 0xFFFF);
    // Layer 6
    tft.setTextColor(MANUAL_COLOR);
    tft.setTextSize(3);
    tft.drawString("MANUAL", 38, 187);
    // Layer 8
    tft.setTextColor(0xFFFF);
    tft.setTextSize(2);
    tft.drawString("MANUAL CONTROL", 71, 60);

    drawManualRows();
}

// ==========================================================
// SCREEN 3  -  STATUS (stats menu)
// ==========================================================
void drawScreen_3(void) {
    tft.fillScreen(0x0);
    tft.setTextFont(1);
    // Layer 1
    tft.setTextColor(0xFFFF);
    tft.setTextSize(3);
    tft.drawString("Current ", 85, 75);
    // Layer 2
    tft.drawString("Predictive", 84, 136);
    // Layer 3
    tft.drawString("Raw Readings ", 84, 192);
    // calendar
    tft.drawBitmap(15, 124, image_calendar_bits, 45, 48, 0xE8EC);
    // phone_book_open
    tft.drawBitmap(19, 188, image_phone_book_open_bits, 34, 32, 0xFFFF);
    // chart
    tft.drawBitmap(15, 61, image_chart_bits, 42, 48, 0x4B1);
    // Layer 7
    tft.drawString("STATS", 117, 21);
    // Layer 8
    tft.drawRect(60, 10, 200, 42, 0xFE00);
    // ch_down copy 1  -  back
    tft.drawBitmap(10, 10, image_ch_down_copy_1_bits, 21, 24, 0xFFFF);
}

// ==========================================================
// DETAIL PAGES  (SELECT or LEFT goes back)
// ==========================================================

static void drawDetailHeader(const char *title)
{
    tft.fillScreen(0x0);
    tft.setTextFont(1);

    tft.drawBitmap(10, 10, image_ch_down_copy_1_bits, 21, 24, 0xFFFF);
    tft.drawRect(60, 10, 200, 42, 0xFE00);

    tft.setTextColor(0xFFFF);
    tft.setTextSize(3);
    tft.setTextDatum(MC_DATUM);
    tft.drawString(title, 160, 31);
    tft.setTextDatum(TL_DATUM);
}

static void drawValueRow(int y, const char *label, const String &value, uint16_t color = 0xFFFF)
{
    tft.setTextSize(2);

    tft.setTextColor(0xBDF7);   // light grey label
    tft.drawString(label, 30, y);

    tft.setTextColor(color);
    tft.drawString(value, 175, y);
}

void drawCurrentReadings()
{
    drawDetailHeader("CURRENT");

    drawValueRow(70,  "AQI",      AQI < 0 ? String("--") : String(AQI));
    drawValueRow(96,  "Status",   AQI_Status, aqiStatusColor());
    drawValueRow(122, "Temp",     String(Temperature, 1) + " C");
    drawValueRow(148, "Humidity", String(Humidity, 1) + " %");
    drawValueRow(174, "Mode",     DeviceMode);
    drawValueRow(200, "ESP1",     ConnectedToESP1 ? String("Linked") : String("Waiting"),
                 ConnectedToESP1 ? ON_COLOR : OFF_COLOR);
}

void drawPredictive()
{
    drawDetailHeader("PREDICT");

    tft.setTextSize(2);
    tft.setTextColor(0xFFFF);
    tft.drawString("No prediction data", 30, 100);
    tft.drawString("on the device yet.", 30, 126);
}

void drawRawReadings()
{
    drawDetailHeader("RAW");

    drawValueRow(64,  "CO2",   String(CO2, 0) + " ppm");
    drawValueRow(88,  "PM1.0", String(PM1) + " ug/m3");
    drawValueRow(112, "PM2.5", String(PM25) + " ug/m3");
    drawValueRow(136, "PM10",  String(PM10) + " ug/m3");
    drawValueRow(160, "MQ135", String(MQ135));
    drawValueRow(184, "Temp",  String(Temperature, 1) + " C");
    drawValueRow(208, "Hum",   String(Humidity, 1) + " %");
}

// ==========================================================
// FOCUS HIGHLIGHT
// ==========================================================
// Each box sits just outside the item so it never overlaps the
// Lopaka artwork. Erasing draws the same box in black.

struct Box { int16_t x, y, w, h; };

static const Box homeBoxes[] = {
    {6, 189, 138, 44},      // mode box
    {271, 10, 40, 40},      // settings gear
};

static const Box manualBoxes[] = {
    {5, 5, 31, 34},         // back
    {21, 87, 278, 42},      // fan row
    {21, 129, 278, 42},     // mist row
};

static const Box statusBoxes[] = {
    {5, 5, 31, 34},         // back
    {8, 57, 308, 55},       // current
    {8, 119, 308, 56},      // predictive
    {8, 181, 308, 46},      // raw readings
};

void drawFocus(Screen screen, int index, bool on)
{
    const Box *boxes;
    int count;

    switch (screen)
    {
    case HOME_SCREEN:   boxes = homeBoxes;   count = 2; break;
    case MANUAL_SCREEN: boxes = manualBoxes; count = 3; break;
    case STATUS_SCREEN: boxes = statusBoxes; count = 4; break;
    default: return;
    }

    if (index < 0 || index >= count)
        return;

    const Box &b = boxes[index];
    uint16_t color = on ? FOCUS_COLOR : TFT_BLACK;

    // 2 px thick outline
    tft.drawRect(b.x, b.y, b.w, b.h, color);
    tft.drawRect(b.x + 1, b.y + 1, b.w - 2, b.h - 2, color);
}
