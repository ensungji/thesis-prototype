// mobile/app/admin/latency-clips.tsx
// Admin → Latency → Clips: the WAV clips latency test answers play.
// Upload: pick a .wav, check it (16 kHz mono 16-bit PCM, 0.1–5 s, ≤ 512 KB,
// lib/wav.ts — the device's own rule), label it with the word it says, and
// store it in the private latency-clips bucket as <word>_<8 hex>.wav. The
// device downloads a clip once and caches it by that name, so a clip is never
// replaced: upload a new one instead.

import { useCallback, useState } from "react";
import { View, Text, Pressable, FlatList, StyleSheet, TextInput, Modal, RefreshControl } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { colors as C, fonts, MIN_TOUCH } from "../../lib/theme";
import { newId } from "../../lib/outbox";
import { isValidWord } from "../../lib/braille";
import { checkClip, type WavInfo } from "../../lib/wav";
import { clipFileName, clipWord, wordFromFileName } from "../../lib/latency-plan";
import { type Clip, listClips, uploadClip } from "../../lib/latency-admin";

type Pending = { fileName: string; bytes: Uint8Array; info: WavInfo };

export default function LatencyClips() {
  const router = useRouter();
  const [clips, setClips] = useState<Clip[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [word, setWord] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    try {
      setClips(await listClips());
      setError("");
    } catch (e) {
      setError((e as Error).message ?? "Could not load the clips");
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );

  async function pick() {
    setMessage("");
    try {
      const DocumentPicker = await import("expo-document-picker");
      const res = await DocumentPicker.getDocumentAsync({ type: ["audio/wav", "audio/x-wav", "audio/wave", "audio/*"], copyToCacheDirectory: true });
      if (res.canceled || !res.assets?.[0]) return;
      const asset = res.assets[0];
      const { File } = await import("expo-file-system");
      const bytes = await new File(asset.uri).bytes();
      const check = checkClip(bytes);
      if (!check.ok) {
        setMessage(`${asset.name}: ${check.error}`);
        return;
      }
      setWord(wordFromFileName(asset.name));
      setPending({ fileName: asset.name, bytes, info: check.info });
    } catch (e) {
      setMessage(`Could not open the file: ${(e as Error).message ?? e}`);
    }
  }

  const w = clipWord(word);
  const wordProblem = !w ? "Type the word the clip says (letters only)." : !isValidWord(w) ? "That isn't a braille word." : "";

  async function upload() {
    if (!pending || !w || wordProblem) return;
    setBusy(true);
    try {
      const name = clipFileName(w, newId().replace(/-/g, "").slice(0, 8));
      await uploadClip(name, pending.bytes);
      setPending(null);
      setMessage(`Uploaded ${name}`);
      await load();
    } catch (e) {
      setMessage(`Upload failed: ${(e as Error).message ?? e}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={s.safe} edges={["top", "bottom"]}>
      <View style={s.header}>
        <Pressable onPress={() => router.back()} style={s.backBtn} accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="chevron-back" size={24} color={C.navy} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={s.title}>Test clips</Text>
          <Text style={s.subtitle}>16 kHz mono 16-bit WAV · up to 5 s</Text>
        </View>
        <Pressable onPress={pick} style={({ pressed }) => [s.addBtn, pressed && { opacity: 0.8 }]} accessibilityRole="button" accessibilityLabel="Upload a WAV clip">
          <Ionicons name="cloud-upload-outline" size={18} color={C.white} />
          <Text style={s.addText}>Upload</Text>
        </Pressable>
      </View>
      {!!message && <Text style={s.message} accessibilityLiveRegion="polite">{message}</Text>}
      {!!error && <Text style={[s.message, { color: C.red }]}>{error}</Text>}
      <FlatList
        data={clips}
        keyExtractor={(c) => c.name}
        contentContainerStyle={{ padding: 16, gap: 8 }}
        refreshControl={<RefreshControl refreshing={false} onRefresh={load} />}
        ListEmptyComponent={!loading ? <Text style={s.muted}>No clips yet. Record each test word as a 1–2 s WAV and upload it.</Text> : null}
        renderItem={({ item }) => (
          <View style={s.row}>
            <Ionicons name="musical-note-outline" size={20} color={C.navy} />
            <View style={{ flex: 1 }}>
              <Text style={s.word}>{item.word}</Text>
              <Text style={s.mono}>{item.name}</Text>
            </View>
            <Text style={s.mono}>
              {item.size != null ? `${(Math.max(0, item.size - 44) / 32000).toFixed(1)} s` : ""}
            </Text>
          </View>
        )}
      />

      <Modal visible={!!pending} transparent animationType="fade" onRequestClose={() => setPending(null)} statusBarTranslucent navigationBarTranslucent>
        <View style={s.backdrop}>
          <View style={s.sheet}>
            <Text style={s.sheetTitle}>Label the clip</Text>
            {pending && (
              <Text style={s.muted}>
                {pending.fileName} · {(pending.info.durationMs / 1000).toFixed(2)} s · 16 kHz mono 16-bit ✓
              </Text>
            )}
            <Text style={s.label}>The word it says</Text>
            <TextInput
              value={word}
              onChangeText={setWord}
              autoCapitalize="characters"
              autoFocus
              style={s.input}
              accessibilityLabel="The word the clip says"
            />
            {!!wordProblem && <Text style={[s.muted, { color: C.brown }]}>{wordProblem}</Text>}
            <View style={s.sheetBtns}>
              <Pressable onPress={() => setPending(null)} style={[s.sheetBtn, s.sheetBtnPlain]} accessibilityRole="button">
                <Text style={[s.addText, { color: C.navy }]}>Cancel</Text>
              </Pressable>
              <Pressable
                onPress={upload}
                disabled={busy || !!wordProblem}
                style={[s.sheetBtn, (busy || !!wordProblem) && { backgroundColor: C.muted }]}
                accessibilityRole="button"
                accessibilityState={{ disabled: busy || !!wordProblem }}
              >
                <Text style={s.addText}>{busy ? "Uploading…" : "Upload"}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.bg },
  header: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8 },
  backBtn: { minWidth: MIN_TOUCH, minHeight: MIN_TOUCH, alignItems: "center", justifyContent: "center" },
  title: { fontFamily: fonts.heading, fontSize: 22, color: C.navy },
  subtitle: { fontFamily: fonts.mono, fontSize: 11, color: C.muted, marginTop: 2 },
  addBtn: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44, paddingHorizontal: 14, borderRadius: 100, backgroundColor: C.navy },
  addText: { fontFamily: fonts.heading, fontSize: 15, color: C.white },
  message: { fontFamily: fonts.body, fontSize: 14, color: C.ink, paddingHorizontal: 16 },
  muted: { fontFamily: fonts.body, fontSize: 13, color: C.muted },
  row: {
    flexDirection: "row", alignItems: "center", gap: 10, minHeight: MIN_TOUCH, padding: 12,
    borderRadius: 12, borderWidth: 1, borderColor: C.border, backgroundColor: C.white,
  },
  word: { fontFamily: fonts.heading, fontSize: 17, color: C.ink },
  mono: { fontFamily: fonts.mono, fontSize: 11, color: C.muted },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.4)", justifyContent: "center", padding: 20 },
  sheet: { backgroundColor: C.white, borderRadius: 16, padding: 20, gap: 10 },
  sheetTitle: { fontFamily: fonts.heading, fontSize: 20, color: C.navy },
  label: { fontFamily: fonts.headingSemi, fontSize: 14, color: C.ink, marginTop: 6 },
  input: {
    minHeight: MIN_TOUCH, borderWidth: 1.5, borderColor: C.border, borderRadius: 12,
    paddingHorizontal: 12, fontFamily: fonts.body, fontSize: 18, color: C.ink,
  },
  sheetBtns: { flexDirection: "row", gap: 10, marginTop: 8 },
  sheetBtn: { flex: 1, minHeight: MIN_TOUCH, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: C.navy },
  sheetBtnPlain: { backgroundColor: C.white, borderWidth: 1.5, borderColor: C.border },
});
