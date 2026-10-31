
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
FirebaseData stream;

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
    if (Firebase.beginStream(stream, devicePath + "/controls/mode"))
    {
        Serial.println("Control Stream Started");
    }
    else
    {
        Serial.print("Stream Error : ");
        Serial.println(stream.errorReason());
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
    switch (deviceState.mode)
    {
    case MODE_ECO:
        json.set("mode", "ECO");
        break;

    case MODE_POWER:
        json.set("mode", "POWER");
        break;

    case MODE_SMART:
        json.set("mode", "SMART");
        break;
    }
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

bool updateModeInFirebase(DeviceMode mode)
{
    if (!Firebase.ready())
        return false;

    FirebaseJson json;

    switch (mode)
    {
    case MODE_ECO:
        json.set("mode", "ECO");
        break;

    case MODE_POWER:
        json.set("mode", "POWER");
        break;

    case MODE_SMART:
        json.set("mode", "SMART");
        break;
    }

    json.set("source", "device");

    json.set("updated_at", millis());

    return Firebase.updateNode(
        fbdo,
        devicePath + "/controls",
        json
    );
}

void uploadHeartbeat()
{
    uploadStatus();
}

void firebaseLoop()
{
    if (!Firebase.ready())
        return;

    if (stream.streamTimeout())
    {

        if (!stream.httpConnected())
            Serial.println("Stream disconnected");

        return;
    }

    if (!stream.dataAvailable())
        return;

    Serial.print("Stream path: ");
    Serial.println(stream.dataPath());

    Serial.print("Stream value: ");
    Serial.println(stream.stringData());

    String mode = stream.stringData();

    if (mode == "ECO")
        deviceState.mode = MODE_ECO;
    else if (mode == "POWER")
        deviceState.mode = MODE_POWER;
    else if (mode == "SMART")
        deviceState.mode = MODE_SMART;
    else
        return;

    sendModePacket(deviceState.mode);
    applyModeOutputs();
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