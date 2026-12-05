/// The few Firebase operations the rtdb backend needs, behind an interface so
/// the repository is tested with a fake.
library;

import 'dart:async';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_database/firebase_database.dart' hide Query;

abstract interface class LiveSource {
  /// Signed-in uid (null when signed out); emits the current value first.
  Stream<String?> get uid;
  String? get currentUid;

  /// users/{uid}/devices mirror: device id to document data.
  Stream<Map<String, Map<String, dynamic>>> memberships(String uid);

  /// The current role of [uid] for [deviceId], read fresh (not cached).
  Future<String?> role(String uid, String deviceId);

  /// RTDB node value as a map (null or empty when missing).
  Stream<Map<String, dynamic>?> node(String path);

  /// RTDB .info/connected.
  Stream<bool> get connected;

  /// Firestore devices/{id}/history docs with fromMs <= timestamp
  /// (< beforeMs when given), oldest first.
  Future<List<Map<String, dynamic>>> historyDocs(
    String deviceId, {
    required int fromMs,
    int? beforeMs,
    required int limit,
  });

  /// RTDB merge update (never set()).
  Future<void> update(String path, Map<String, Object?> value);

  /// The server-time placeholder for [update].
  Object get serverTimestamp;
}

Map<String, dynamic>? _asMap(Object? v) =>
    v is Map ? v.map((k, val) => MapEntry(k.toString(), val)) : null;

class FirebaseLiveSource implements LiveSource {
  FirebaseLiveSource({
    FirebaseAuth? auth,
    FirebaseFirestore? firestore,
    FirebaseDatabase? database,
  }) : _auth = auth ?? FirebaseAuth.instance,
       _fs = firestore ?? FirebaseFirestore.instance,
       _db = database ?? FirebaseDatabase.instance;

  final FirebaseAuth _auth;
  final FirebaseFirestore _fs;
  final FirebaseDatabase _db;

  @override
  Stream<String?> get uid => _auth.authStateChanges().map(
    (u) => u == null || u.isAnonymous ? null : u.uid,
  );

  @override
  String? get currentUid {
    final u = _auth.currentUser;
    return u == null || u.isAnonymous ? null : u.uid;
  }

  @override
  Stream<Map<String, Map<String, dynamic>>> memberships(String uid) => _fs
      .collection('users')
      .doc(uid)
      .collection('devices')
      .snapshots()
      .map((q) => {for (final d in q.docs) d.id: d.data()});

  @override
  Future<String?> role(String uid, String deviceId) async {
    final d = await _fs
        .collection('users')
        .doc(uid)
        .collection('devices')
        .doc(deviceId)
        .get(const GetOptions(source: Source.server));
    final r = d.data()?['role'];
    return r is String ? r : null;
  }

  @override
  Stream<Map<String, dynamic>?> node(String path) =>
      _db.ref(path).onValue.map((e) => _asMap(e.snapshot.value));

  @override
  Stream<bool> get connected =>
      _db.ref('.info/connected').onValue.map((e) => e.snapshot.value == true);

  @override
  Future<List<Map<String, dynamic>>> historyDocs(
    String deviceId, {
    required int fromMs,
    int? beforeMs,
    required int limit,
  }) async {
    Query<Map<String, dynamic>> q = _fs
        .collection('devices')
        .doc(deviceId)
        .collection('history')
        .where('timestamp', isGreaterThanOrEqualTo: fromMs);
    if (beforeMs != null) q = q.where('timestamp', isLessThan: beforeMs);
    final snap = await q.orderBy('timestamp').limit(limit).get();
    return [for (final d in snap.docs) d.data()];
  }

  @override
  Future<void> update(String path, Map<String, Object?> value) =>
      _db.ref(path).update(value);

  @override
  Object get serverTimestamp => ServerValue.timestamp;
}
