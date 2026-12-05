#include "acquisition_telemetry.h"
#include <functional>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <vector>
#ifdef PURA_LEGACY_REFERENCE
#include "sensors.h"
#include "legacy_io.h"
#include <Wire.h>
namespace legacy_io {
uint64_t now = 0;
bool scdFresh = false;
float co2 = 460, temperature = 23.5f, humidity = 48.25f;
int raw = 912, uart = -1, baud = 0, rx = -1, tx = -1, sda = -1, scl = -1;
std::vector<uint8_t> bytes;
}
LegacyConsole Serial;
LegacyWire Wire;
#endif
using namespace pura;
#define CHECK(x) do { if (!(x)) throw std::runtime_error(#x); } while (false)
static int passed = 0;
static void test(const char* name, const std::function<void()>& fn) {
  fn(); ++passed; std::cerr << "PASS adapter " << name << '\n';
}
constexpr uint64_t epoch = 1792585800000ULL; // Synthetic clock, not hardware evidence.
struct Http : HttpTransport {
  int status = 503;
  std::vector<std::string> bodies;
  int post(const std::string&, const std::string& json) override { bodies.push_back(json); return status; }
};
static SensorSnapshot snapshot(uint64_t when = 2000) {
  return {{11,34,45,when,true}, {460.125,23.5,48.25,when,true}, 912, when, true};
}
struct Fixture {
  Clock clock;
  AnchoredMeasurementClock utc{clock};
  BootEventIdentity identity{"synthetic-boot"};
  EventCounter sequence;
  Outbox outbox;
  AcquisitionTelemetryAdapter adapter{"PA-ADAPTER-FIXTURE",EventSource::Hardware,utc,identity,sequence,outbox};
  Http http;
  Fixture() { CHECK(clock.synchronize(epoch,1000)); }
  std::string send(uint64_t now = 2000) { outbox.tick(http,true,true,now); CHECK(!http.bodies.empty()); return http.bodies.back(); }
};
int main(int argc, char** argv) {
 try {
  if (argc > 1 && std::string(argv[1]) == "--emit") {
    Fixture f; CHECK(f.adapter.admit(snapshot(),2000)); std::cout << f.send() << '\n'; return 0;
  }
  test("exact successful acquisition mapping and no derived measurements", [] {
    Fixture f; CHECK(f.adapter.admit(snapshot(),2000)); const auto json=f.send();
    for(const auto* field:{"\"pm1\":11.00","\"pm25\":34.00","\"pm10\":45.00","\"co2\":460.125",
        "\"temperature\":23.5","\"humidity\":48.25","\"mq135_raw\":912","\"source\":\"hardware\""})
      CHECK(json.find(field)!=std::string::npos);
    for(const auto* field:{"gas_index","voc_index","pm25_raw","counter"}) CHECK(json.find(field)==std::string::npos);
    CHECK(f.sequence.current()==1);
  });
  test("missing optional groups remain absent, genuine raw ADC zero remains numeric zero", [] {
    Fixture f; auto s=snapshot(); s.scd.valid=false; s.mqAvailable=false;
    CHECK(f.adapter.admit(s,2000)); auto json=f.send();
    for(const auto* field:{"co2","temperature","humidity","mq135_raw"}) CHECK(json.find(field)==std::string::npos);
    Fixture z; s=snapshot(); s.mqRaw=0; CHECK(z.adapter.admit(s,2000));
    CHECK(z.send().find("\"mq135_raw\":0")!=std::string::npos);
  });
  test("missing, stale, future and out-of-range required PMS frames suppress admission", [] {
    for(int kind=0;kind<6;++kind) {
      Fixture f; auto s=snapshot(); uint64_t now=2000;
      if(kind==0)s.pm.valid=false;
      if(kind==1)now=12001;
      if(kind==2)s.pm.sampled=2001;
      if(kind==3)s.pm.pm1=5001;
      if(kind==4)s.pm.pm25=5001;
      if(kind==5)s.pm.pm10=5001;
      CHECK(!f.adapter.admit(s,now)); CHECK(f.sequence.current()==0 && f.outbox.size()==0);
    }
  });
  test("cached PM cannot become a second event just because it is polled again", [] {
    Fixture f; const auto s=snapshot(); CHECK(f.adapter.admit(s,2000));
    CHECK(!f.adapter.admit(s,2001)); CHECK(!f.adapter.admit(s,12001));
    CHECK(f.sequence.current()==1 && f.outbox.size()==1);
    CHECK(f.adapter.admit(snapshot(12002),12002)); CHECK(f.sequence.current()==2);
  });
  test("optional success timestamps expire independently and future samples are omitted", [] {
    for(int kind=0;kind<3;++kind) {
      Fixture f; auto s=snapshot(20000);
      s.scd.sampled=kind==0 ? 4999 : 20001; s.mqSampled=kind==0 ? 17999 : 20001;
      if(kind==2) {s.scd.valid=false; s.mqAvailable=false;}
      CHECK(f.adapter.admit(s,20000)); const auto json=f.send(20000);
      CHECK(json.find("co2")==std::string::npos && json.find("mq135_raw")==std::string::npos);
    }
  });
  test("invalid optional measurements do not contaminate a valid PM event", [] {
    Fixture f; auto s=snapshot(); s.scd.co2=std::numeric_limits<double>::quiet_NaN(); s.mqRaw=4096;
    CHECK(f.adapter.admit(s,2000)); const auto json=f.send();
    CHECK(json.find("co2")==std::string::npos && json.find("mq135_raw")==std::string::npos);
  });
  test("unsynchronized clock and pre-anchor readings create no cloud events", [] {
    Clock c; AnchoredMeasurementClock utc(c); BootEventIdentity id("boot"); EventCounter n; Outbox q;
    AcquisitionTelemetryAdapter a("PA-ADAPTER-FIXTURE",EventSource::Hardware,utc,id,n,q);
    CHECK(!a.admit(snapshot(),2000)); CHECK(c.synchronize(epoch,3000));
    CHECK(!a.admit(snapshot(),3000)); CHECK(q.size()==0 && n.current()==0);
  });
  test("measurement UTC is anchored to acquisition, never transmission time", [] {
    Fixture f; CHECK(f.adapter.admit(snapshot(),9000)); const auto json=f.send(9000);
    CHECK(json.find("\"timestamp\":"+std::to_string(epoch+1000))!=std::string::npos);
    CHECK(json.find("\"timestamp\":2000")==std::string::npos);
  });
  test("bounded clock holdover expires while local snapshots remain usable", [] {
    Fixture f; const uint64_t end=1000+86400000ULL;
    CHECK(f.adapter.admit(snapshot(end),end));
    CHECK(!f.adapter.admit(snapshot(end+1),end+1));
    CHECK(f.sequence.current()==1); CHECK(f.clock.synchronize(epoch+86400001ULL,end+1));
    CHECK(f.adapter.admit(snapshot(end+2),end+2));
  });
  test("identity and sequence are injected and advance on enqueue only", [] {
    struct Identity : EventIdentity { std::string make(uint64_t n) const override {return "injected-"+std::to_string(n);} } id;
    struct Sequence : EventSequence { uint64_t n=40; unsigned calls=0; uint64_t current()const override{return n;} void admitted()override{++n;++calls;} } seq;
    Fixture f; AcquisitionTelemetryAdapter a("PA-ADAPTER-FIXTURE",EventSource::Hardware,f.utc,id,seq,f.outbox);
    CHECK(a.admit(snapshot(),2000)); CHECK(seq.calls==1 && seq.n==41);
    CHECK(f.send().find("\"event_id\":\"injected-41\"")!=std::string::npos);
    f.outbox.tick(f.http,true,true,3000); CHECK(seq.calls==1);
  });
  test("identities, UTC and serialized bytes stay frozen through retries and resync", [] {
    Fixture f; CHECK(f.adapter.admit(snapshot(),2000)); f.send();
    CHECK(f.clock.synchronize(epoch+99999,2500)); f.http.status=-1; f.outbox.tick(f.http,true,true,3000);
    f.http.status=202; f.outbox.tick(f.http,true,true,5000);
    CHECK(f.http.bodies.size()==3 && f.http.bodies[0]==f.http.bodies[1] && f.http.bodies[1]==f.http.bodies[2]);
    CHECK(f.sequence.current()==1 && f.outbox.accepted==1);
  });
  test("full queue does not consume sequence or successful sample", [] {
    Fixture f; for(uint64_t i=0;i<4;++i)CHECK(f.adapter.admit(snapshot(2000+i),2000+i));
    CHECK(!f.adapter.admit(snapshot(2004),2004)); CHECK(f.sequence.current()==4);
    f.http.status=202; f.outbox.tick(f.http,true,true,2004);
    CHECK(f.adapter.admit(snapshot(2004),2004)); CHECK(f.sequence.current()==5);
  });
  test("bad identity, exhausted sequence and authentication latch fail closed", [] {
    Fixture f; BootEventIdentity bad("bad/boot");
    AcquisitionTelemetryAdapter a("PA-ADAPTER-FIXTURE",EventSource::Hardware,f.utc,bad,f.sequence,f.outbox);
    CHECK(!a.admit(snapshot(),2000)); CHECK(f.sequence.current()==0);
    struct Exhausted : EventSequence {uint64_t current()const override{return kMaxSafeInteger;} void admitted()override{throw std::runtime_error("must not advance");}} seq;
    AcquisitionTelemetryAdapter b("PA-ADAPTER-FIXTURE",EventSource::Hardware,f.utc,f.identity,seq,f.outbox);
    CHECK(!b.admit(snapshot(),2000)); CHECK(f.adapter.admit(snapshot(),2000));
    f.http.status=401; f.send(); CHECK(!f.adapter.admit(snapshot(3000),3000)); CHECK(f.sequence.current()==1);
  });
  test("simulator provenance is explicit; unknown provenance and fake uptime clock rejected", [] {
    Fixture f; AcquisitionTelemetryAdapter sim("PA-ADAPTER-FIXTURE",EventSource::Simulator,f.utc,f.identity,f.sequence,f.outbox);
    CHECK(sim.admit(snapshot(),2000)); CHECK(f.send().find("\"source\":\"simulator\"")!=std::string::npos);
    Fixture bad; AcquisitionTelemetryAdapter unknown("PA-ADAPTER-FIXTURE",static_cast<EventSource>(99),bad.utc,bad.identity,bad.sequence,bad.outbox);
    CHECK(!unknown.admit(snapshot(),2000));
    struct Uptime : MeasurementClock {bool at(uint64_t s,uint64_t,uint64_t& t)const override{t=s;return true;}} uptime;
    AcquisitionTelemetryAdapter noEpoch("PA-ADAPTER-FIXTURE",EventSource::Hardware,uptime,bad.identity,bad.sequence,bad.outbox);
    CHECK(!noEpoch.admit(snapshot(),2000)); CHECK(bad.sequence.current()==0);
  });
#ifdef PURA_LEGACY_REFERENCE
  test("unmodified archived PMS7003 decoder supplies atmospheric PM to the adapter", [] {
    using namespace legacy_io;
    now=0; initSensors(); CHECK(uart==1 && baud==9600 && rx==25 && tx==26 && sda==21 && scl==22);
    now=50000; bytes.assign(32,0); bytes[0]=0x42; bytes[1]=0x4d; bytes[3]=28;
    // CF=1 fields deliberately disagree with atmospheric fields.
    bytes[5]=100; bytes[7]=200; bytes[9]=250; bytes[11]=11; bytes[13]=34; bytes[15]=45;
    unsigned sum=0; for(unsigned i=0;i<30;++i)sum+=bytes[i]; bytes[30]=sum>>8; bytes[31]=sum&255;
    scdFresh=true; readSensors();
    CHECK(::pm1==11 && ::pm25==34 && ::pm10==45 && ::mq135_raw==912);
    Fixture f; auto s=snapshot(now); s.pm={::pm1,::pm25,::pm10,now,true};
    s.scd={::co2,::temperature,::humidity,now,true}; s.mqRaw=::mq135_raw;
    CHECK(f.adapter.admit(s,now)); CHECK(f.send(now).find("\"pm25\":34.00")!=std::string::npos);
    now+=1000; readSensors(); // No new packet/measurement: legacy values persist.
    CHECK(::pm25==34 && ::co2==460); CHECK(!f.adapter.admit(s,now));
  });
#endif
  std::cout << "ACQUISITION_ADAPTER_PASS count=" << passed << '\n'; return 0;
 } catch(const std::exception& e) {std::cerr << "ACQUISITION_ADAPTER_FAIL " << e.what() << '\n'; return 1;}
}
