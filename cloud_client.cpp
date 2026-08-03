
#include "cloud_client.h"

#include <Arduino.h>
#include <FirebaseESP32.h>
#include <addons/TokenHelper.h>

#include "config.h"
#include "structs.h"
#include "aqi.h"
#include "uart_manager.h"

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
    json.set("fan", false);
    json.set("mist", false);
    switch (deviceState.mode)
    {
    case MODE_IDEAL:
        json.set("mode", "IDEAL");
        break;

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
    case MODE_IDEAL:
        json.set("mode", "IDEAL");
        break;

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

    if (mode == "IDEAL")
        deviceState.mode = MODE_IDEAL;
    else if (mode == "ECO")
        deviceState.mode = MODE_ECO;
    else if (mode == "POWER")
        deviceState.mode = MODE_POWER;
    else if (mode == "SMART")
        deviceState.mode = MODE_SMART;
    else
        return;

    sendModePacket(deviceState.mode);
}