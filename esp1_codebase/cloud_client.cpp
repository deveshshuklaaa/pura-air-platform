
#include "cloud_client.h"

#include <Arduino.h>
#include <FirebaseESP32.h>
#include <addons/TokenHelper.h>

#include "config.h"
#include "structs.h"
#include "aqi.h"
#include "uart_manager.h"
#include "control.h"

FirebaseData fbdo;

FirebaseAuth auth;
FirebaseConfig config;

String devicePath = "/devices/" DEVICE_ID;


void initFirebase()
{
    config.api_key = API_KEY;
    config.database_url = DATABASE_URL;
    config.token_status_callback = tokenStatusCallback;

    Serial.println("Signing in...");

    if (Firebase.signUp(&config, &auth, "", ""))
    {
        Serial.println("Firebase Authentication Success");
    }
    else
    {
        Serial.println("Firebase Auth Failed");
        Serial.print("Error code: ");
        Serial.println(config.signer.signupError.code);

        Serial.print("Error message: ");
        Serial.println(config.signer.signupError.message.c_str());
    }
    Serial.println("SignUp finished");    

    config.timeout.serverResponse = 10000;
    fbdo.setBSSLBufferSize(4096, 1024);
    Firebase.begin(&config, &auth);

    Firebase.reconnectWiFi(true);

    Serial.print("Firebase ready: ");
    Serial.println(Firebase.ready());
        
    if (Firebase.ready())
    {
        Serial.println("Firebase Ready");
    }
    else
    {
        Serial.println("Firebase Not Ready");
    }
}

bool pushSensorData()
{
    if (!Firebase.ready())
        return false;

    FirebaseJson json;

    json.set("co2", sensorData.co2);
    json.set("temperature", sensorData.temperature);
    json.set("humidity", sensorData.humidity);
    json.set("pm1", sensorData.pm1);
    json.set("pm25", sensorData.pm25);
    json.set("pm10", sensorData.pm10);
    json.set("mq135_raw", sensorData.mq135_raw);
    json.set("pm25_raw", sensorData.pm25_raw);   // before correction/smoothing
    static int counter = 0;
    counter++;

    json.set("counter", counter);
    json.set("timestamp", millis());

    if (!Firebase.updateNode(
            fbdo,
            devicePath + "/sensors",
            json))
    {
        Serial.println(fbdo.errorReason());
        return false;
    }
    return true;
}


bool uploadState()
{
    if (!Firebase.ready())
        return false;

    FirebaseJson json;
    json.set("aqi", sensorData.aqi);
    json.set("aqi_scale", "NAQI");   // Indian National AQI (CPCB)
    json.set("co2", sensorData.co2);
    json.set("temperature", sensorData.temperature);
    json.set("humidity", sensorData.humidity);
    json.set("pm1", sensorData.pm1);
    json.set("pm25", sensorData.pm25);
    json.set("pm10", sensorData.pm10);
    
    json.set(
        "dominant_pollutant",
        getDominantPollutant(
            sensorData.pm25,
            sensorData.pm10
        )
    );
    json.set("fan", deviceState.fanOn);
    json.set("mist", deviceState.mistOn);
    // "mode" is deliberately NOT sent here: the app writes state/mode,
    // and this upload runs every few seconds. See firebaseLoop().
    json.set("last_updated", millis());
    return Firebase.updateNode(
        fbdo,
        devicePath + "/state",
        json);
}


bool uploadStatus()
{
    if (!Firebase.ready())
        return false;
    FirebaseJson json;

    json.set("online", true);
    json.set("lastSeen", millis());
    json.set("firmware", FIRMWARE_VERSION);
    json.set("device_type", DEVICE_TYPE);
    return Firebase.updateNode(
        fbdo,
        devicePath + "/status",
        json);
}

void uploadHeartbeat()
{
    uploadStatus();
}

// ==================================================
// Mode sync with the app  (/devices/<id>/state/mode)
// ==================================================
//
// The app writes state/mode. ESP1 reads it every MODE_POLL_INTERVAL
// and switches mode when it differs from the device's mode.
// ESP1 writes state/mode ONLY when the mode is changed on the device
// (ESP2's screen). Until that write succeeds, polled values are
// ignored so the old cloud value can't undo the local change.

static bool modeUploadPending = false;
static bool pollSoon = true;
static unsigned long lastModePoll = 0;

static const char *modeName(DeviceMode mode)
{
    switch (mode)
    {
    case MODE_ECO:   return "ECO";
    case MODE_POWER: return "POWER";
    case MODE_SMART: return "SMART";
    }
    return "SMART";
}

static bool parseMode(const String &text, DeviceMode &out)
{
    if (text == "ECO")   { out = MODE_ECO;   return true; }
    if (text == "POWER") { out = MODE_POWER; return true; }
    if (text == "SMART") { out = MODE_SMART; return true; }
    return false;
}

void requestModeUpload()
{
    modeUploadPending = true;
    pollSoon = true;   // write on the next loop, not in 3 s
}

void firebaseLoop()
{
    if (!Firebase.ready())
        return;

    unsigned long now = millis();
    if (!pollSoon && now - lastModePoll < MODE_POLL_INTERVAL)
        return;

    pollSoon = false;
    lastModePoll = now;

    String path = devicePath + "/state/mode";

    // 1. A mode chosen on the device goes up first
    if (modeUploadPending)
    {
        if (Firebase.setString(fbdo, path, modeName(deviceState.mode)))
        {
            modeUploadPending = false;
            Serial.print("Mode -> Firebase: ");
            Serial.println(modeName(deviceState.mode));
        }
        else
        {
            Serial.print("Mode upload failed, will retry: ");
            Serial.println(fbdo.errorReason());
        }
        return;
    }

    // 2. Otherwise check whether the app changed it
    if (!Firebase.get(fbdo, path))
    {
        Serial.print("Mode read failed: ");
        Serial.println(fbdo.errorReason());
        return;
    }

    if (fbdo.dataType() == "null")
    {
        // No mode in Firebase yet: publish the device's mode
        requestModeUpload();
        return;
    }

    if (fbdo.dataType() != "string")
        return;

    String cloud = fbdo.stringData();
    cloud.trim();

    DeviceMode mode;
    if (!parseMode(cloud, mode))
        return;   // unknown value (e.g. old "IDEAL"/"AUTO"): ignore

    if (mode == deviceState.mode)
        return;   // nothing changed

    deviceState.mode = mode;
    Serial.print("Mode from app: ");
    Serial.println(cloud);

    sendModePacket(mode);   // update ESP2's screen
    applyModeOutputs();     // fan / mist for the new mode
}

// ==================================================
// Forecast  (/devices/<id>/forecast)  -  used in SMART mode
// ==================================================
//
// The AI model writes the forecast node. In SMART mode ESP1 reads
// its "fan" and "mist" fields (true/false) and passes them to ESP2:
//   "forecast": {
//     "aqi_10min": 60,
//     "aqi_30min": 59,
//     "calculated_at": 1771442810877,
//     "fan": true,
//     "mist": false
//   }
// ESP1 only reads this node, it never writes to it.

bool readForecastOutputs()
{
    if (!Firebase.ready())
        return false;

    if (!Firebase.getJSON(fbdo, devicePath + "/forecast"))
    {
        Serial.print("Forecast read failed: ");
        Serial.println(fbdo.errorReason());
        return false;
    }

    if (fbdo.dataType() != "json")
    {
        Serial.println("Forecast node missing");
        return false;
    }

    FirebaseJson &json = fbdo.jsonObject();
    FirebaseJsonData fan, mist;

    json.get(fan, "fan");
    json.get(mist, "mist");

    if (!fan.success || !mist.success)
    {
        Serial.println("Forecast has no fan/mist fields yet");
        return false;
    }

    updateForecastOutputs(fan.boolValue, mist.boolValue);
    return true;
}