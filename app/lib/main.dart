import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'data/firebase/firebase_bootstrap.dart';
import 'design/tokens.dart';
import 'screens/auth/sign_in_screen.dart';
import 'screens/shell.dart';
import 'state/auth_providers.dart';
import 'state/providers.dart';

const String _backend = String.fromEnvironment('BACKEND', defaultValue: 'demo');

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  if (_backend == 'firebase') {
    // Only in firebase mode; demo and api never touch Firebase.
    final init = await initFirebase();
    if (!init.ok) {
      runApp(FirebaseSetupErrorApp(message: init.error!));
      return;
    }
  } else if (_backend == 'rtdb') {
    // Default options from android/app/google-services.json (the same
    // Firebase Android registration as the root app; no secrets in code).
    try {
      await Firebase.initializeApp();
    } catch (e) {
      debugPrint('Firebase init failed: $e');
      runApp(
        const FirebaseSetupErrorApp(
          message: 'Firebase could not start. Check google-services.json.',
        ),
      );
      return;
    }
  }
  runApp(const ProviderScope(child: PuraAirApp()));
}

class PuraAirApp extends ConsumerWidget {
  const PuraAirApp({super.key, this.home});

  /// Lets tests open a specific screen.
  final Widget? home;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    ref.watch(alertsPermissionProvider);
    return MaterialApp(
      title: 'Pura Air',
      debugShowCheckedModeBanner: false,
      theme: buildTheme(Brightness.light),
      darkTheme: buildTheme(Brightness.dark),
      themeMode: ref.watch(themeModeProvider),
      home: AuthGate(child: home ?? const Shell()),
    );
  }
}
