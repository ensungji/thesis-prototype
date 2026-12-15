// mobile/app/admin/index.tsx
// Admin dashboard: teacher accounts (create, edit, deactivate), speech grading
// agreement, maintenance mode switch, and links to Activities (read-only overview + hide / unhide), Logs
// and Latency (stats, clips, test runner; ends a test run the app left open).

import { useState, useCallback } from "react";
import {
  View,
  Text,
  Pressable,
  FlatList,
  Modal,
  StyleSheet,
  RefreshControl,
  useWindowDimensions,
  BackHandler,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter, useFocusEffect, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { supabase } from "../../lib/supabase";
import { colors as C, fonts } from "../../lib/theme";
import { BrailleLoader } from "../../components/BrailleLoader";
import { Toast } from "../../components/Toast";
import { type AdminAgreement, agreementSentence, loadAdminAgreement } from "../../lib/review";
import { MaintenanceCard } from "../../components/MaintenanceCard";
import { endOrphanRuns } from "../../lib/latency-admin";

// ── Types ─────────────────────────────────────────────────────────────────────

type Teacher = {
  id: string;
  email: string;
  full_name: string;
  role: string;
  title: string | null;
  institution: string | null;
  is_active: boolean;
  created_at: string;
  pending_approval?: boolean; // signed up in the app, not approved yet (migration 28)
};

/** Signed up in the app and still waiting: inactive + pending_approval. */
const isPending = (t: Pick<Teacher, "is_active" | "pending_approval">) => !t.is_active && !!t.pending_approval;

const signedUpOn = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

// ── Helpers ───────────────────────────────────────────────────────────────────

function getInitials(name: string): string {
  return name
    .trim()
    .split(" ")
    .map((w) => w[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);
}

// ── Teacher card ──────────────────────────────────────────────────────────────

function TeacherCard({
  teacher,
  onPress,
}: {
  teacher: Teacher;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.card, pressed && { opacity: 0.85 }]}
      accessibilityRole="button"
    >
      <View
        style={[
          styles.avatar,
          !teacher.is_active && { backgroundColor: C.muted },
        ]}
      >
        <Text style={styles.avatarText}>
          {getInitials(teacher.full_name || teacher.email)}
        </Text>
      </View>
      <View style={styles.cardInfo}>
        <View style={styles.cardNameRow}>
          <Text style={styles.teacherName}>{teacher.full_name || "—"}</Text>
          <View
            style={[
              styles.badge,
              { backgroundColor: teacher.is_active ? C.greenBg : isPending(teacher) ? C.brownBg : C.redBg },
            ]}
          >
            <Text
              style={[
                styles.badgeText,
                { color: teacher.is_active ? C.green : isPending(teacher) ? C.brown : C.red },
              ]}
            >
              {teacher.is_active ? "Active" : isPending(teacher) ? "Pending" : "Inactive"}
            </Text>
          </View>
        </View>
        <Text style={styles.teacherEmail}>{teacher.email}</Text>
        {(teacher.title || teacher.institution) && (
          <Text style={styles.teacherMeta} numberOfLines={1}>
            {[teacher.title, teacher.institution].filter(Boolean).join(" · ")}
          </Text>
        )}
      </View>
      <Ionicons name="chevron-forward" size={16} color={C.muted} />
    </Pressable>
  );
}

// ── Pending sign-up card (Approve) ────────────────────────────────────────────

function PendingCard({ teacher, onApprove, onPress }: { teacher: Teacher; onApprove: () => void; onPress: () => void }) {
  return (
    <View style={[styles.card, styles.pendingCard]}>
      <Pressable
        onPress={onPress}
        style={({ pressed }) => [styles.pendingInfo, pressed && { opacity: 0.8 }]}
        accessibilityRole="button"
        accessibilityLabel={`${teacher.full_name || teacher.email}, waiting for approval. More options`}
      >
        <View style={[styles.avatar, { backgroundColor: C.brown }]}>
          <Text style={styles.avatarText}>{getInitials(teacher.full_name || teacher.email)}</Text>
        </View>
        <View style={styles.cardInfo}>
          <Text style={styles.teacherName}>{teacher.full_name || "—"}</Text>
          <Text style={styles.teacherEmail}>{teacher.email}</Text>
          {(teacher.title || teacher.institution) && (
            <Text style={styles.teacherMeta} numberOfLines={2}>
              {[teacher.title, teacher.institution].filter(Boolean).join(" · ")}
            </Text>
          )}
          <Text style={styles.pendingDate}>Signed up {signedUpOn(teacher.created_at)}</Text>
        </View>
      </Pressable>
      <Pressable
        onPress={onApprove}
        style={({ pressed }) => [styles.approveBtn, pressed && { opacity: 0.8 }]}
        accessibilityRole="button"
        accessibilityLabel={`Approve ${teacher.full_name || teacher.email}`}
      >
        <Ionicons name="checkmark-circle-outline" size={18} color={C.green} />
        <Text style={styles.approveText}>Approve</Text>
      </Pressable>
    </View>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────

export default function AdminDashboard() {
  const router = useRouter();
  // Android Back on the Admin Panel leaves the app instead of showing the
  // welcome screen while still signed in (open sheets handle Back themselves)
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        BackHandler.exitApp();
        return true;
      });
      return () => sub.remove();
    }, []),
  );

  // Header layout: one row on wide screens, two rows on phones
  const { width } = useWindowDimensions();
  const wideHeader = width >= 520;
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{
    created?: string;
    updated?: string;
  }>();

  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Sign-out confirm sheet
  const [signOutModal, setSignOutModal] = useState(false);
  const [signingOut, setSigningOut]     = useState(false);

  // Options sheet
  const [optionsModal, setOptionsModal] = useState(false);
  const [selected, setSelected] = useState<Teacher | null>(null);

  // Custom confirm sheet (replaces Alert.alert)
  const [confirmModal, setConfirmModal] = useState(false);
  const [confirmTarget, setConfirmTarget] = useState<Teacher | null>(null);
  const [confirming, setConfirming] = useState(false);

  // Toast
  type ToastState = { message: string; detail?: string; variant: "success" | "delete" | "warning" } | null;
  const [toast, setToast] = useState<ToastState>(null);

  // Speech grading agreement over every reviewed session (migration 23)
  const [agreement, setAgreement] = useState<AdminAgreement | null>(null);
  const [agreementError, setAgreementError] = useState("");

  // ── Load ───────────────────────────────────────────────────────────────────

  const loadAgreement = useCallback(async () => {
    const res = await loadAdminAgreement();
    if (res.error !== null) setAgreementError(res.error);
    else {
      setAgreement(res.data);
      setAgreementError("");
    }
  }, []);

  const loadTeachers = useCallback(async () => {
    const { data } = await supabase
      .from("profiles")
      .select("*")
      .eq("role", "teacher")
      .order("full_name");
    setTeachers(data ?? []);
    setLoading(false);
    setRefreshing(false);
  }, []);

  // On focus: load data + toast params, subscribe to realtime.
  // On blur:  unsubscribe so we never accumulate duplicate channels.
  useFocusEffect(
    useCallback(() => {
      loadTeachers();
      loadAgreement();
      // A latency test the app never ended (closed mid-run): end it now, so
      // the device goes back to its learner
      endOrphanRuns().then((n) => {
        if (n > 0) setToast({ message: "Latency test ended", detail: `${n} test session(s) left open were ended`, variant: "warning" });
      });

      if (params.created) {
        setToast({ message: "Account created", detail: params.created, variant: "success" });
        router.setParams({ created: undefined });
      }
      if (params.updated) {
        setToast({ message: "Profile updated", detail: params.updated, variant: "success" });
        router.setParams({ updated: undefined });
      }

      // Realtime — re-fetch the full list on any change to the profiles table.
      // Unique name per mount — prevents Supabase channel cache collisions.
      const channel = supabase
        .channel(`admin-profiles-realtime-${Date.now()}`)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "profiles" },
          () => loadTeachers(),
        )
        .subscribe();

      return () => {
        supabase.removeChannel(channel);
      };
    }, [loadTeachers, loadAgreement, params.created, params.updated, router]),
  );

  // ── Toggle active — opens custom confirm sheet ──────────────────────────────

  function requestToggle(teacher: Teacher) {
    setOptionsModal(false);
    // Small delay so the options sheet finishes closing before confirm opens
    setTimeout(() => {
      setConfirmTarget(teacher);
      setConfirmModal(true);
    }, 280);
  }

  async function confirmToggle() {
    if (!confirmTarget) return;
    setConfirming(true);
    const newState = !confirmTarget.is_active;
    const approving = isPending(confirmTarget);
    // The edge function also bans / unbans the login, so a deactivated
    // teacher can't sign in or keep refreshing their session
    const res = await supabase.functions.invoke("set-teacher-active", {
      body: { teacherId: confirmTarget.id, active: newState },
    });
    setConfirming(false);
    setConfirmModal(false);
    if (res.error || res.data?.error) {
      setToast({
        message: "Couldn't change the account",
        detail: res.data?.error ?? res.error?.message ?? "Try again.",
        variant: "delete",
      });
      setConfirmTarget(null);
      return;
    }
    loadTeachers();
    setToast({
      message: approving ? "Teacher approved" : newState ? "Teacher activated" : "Teacher deactivated",
      detail: confirmTarget.full_name || confirmTarget.email,
      variant: newState ? "success" : "delete",
    });
    setConfirmTarget(null);
  }

  // ── Sign out ───────────────────────────────────────────────────────────────

  function signOut() {
    setSignOutModal(true);
  }

  async function confirmSignOut() {
    setSigningOut(true);
    // Clear active device claim so next login doesn't falsely detect a conflict
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      await supabase
        .from("profiles")
        .update({ active_device_id: null })
        .eq("id", user.id);
    }
    await supabase.auth.signOut();
    // router.replace("/") is handled automatically by the auth listener in _layout
    setSigningOut(false);
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <SafeAreaView style={styles.safe} edges={["top"]}>
        <View style={styles.center}>
          <BrailleLoader size={16} />
        </View>
      </SafeAreaView>
    );
  }

  // Pending sign-ups are inactive too, but counted on their own (not as Inactive)
  const pending       = teachers.filter(isPending);
  const others        = teachers.filter((t) => !isPending(t));
  const activeCount   = teachers.filter((t) => t.is_active).length;
  const pendingCount  = pending.length;
  const inactiveCount = teachers.length - activeCount - pendingCount;

  // For the confirm sheet
  const isDeactivating = confirmTarget?.is_active ?? true;
  const isApproving = !!confirmTarget && isPending(confirmTarget);

  const openOptions = (t: Teacher) => {
    setSelected(t);
    setOptionsModal(true);
  };
  const requestApprove = (t: Teacher) => {
    setConfirmTarget(t);
    setConfirmModal(true);
  };

  const SignOutButton = (
    <Pressable
      onPress={signOut}
      style={({ pressed }) => [styles.headerBtn, styles.headerBtnSignOut, pressed && { opacity: 0.7 }]}
      accessibilityRole="button"
      accessibilityLabel="Sign out"
    >
      <Ionicons name="log-out-outline" size={18} color={C.red} />
      <Text style={styles.headerBtnText}>Sign Out</Text>
    </Pressable>
  );

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      {/* Header. Phones: title + Sign Out on top, Activities / Logs as two
          equal buttons below. Wide screens (≥ 520 dp): everything on one row.
          Every button is at least 44 px tall; labels never truncate (the
          rows wrap with large system font sizes). */}
      <View style={[styles.header, wideHeader && styles.headerWide]}>
        <View style={styles.headerTop}>
          <View style={styles.headerTitle}>
            <Text style={styles.title} numberOfLines={1}>Admin Panel</Text>
            <Text style={styles.subtitle}>Braille D.O.T.S</Text>
          </View>
          {!wideHeader && SignOutButton}
        </View>
        <View style={[styles.headerNav, wideHeader && styles.headerNavWide]}>
          <Pressable
            onPress={() => router.push("/admin/activities" as any)}
            style={({ pressed }) => [styles.headerBtn, styles.headerBtnNav, !wideHeader && styles.headerBtnGrow, pressed && { opacity: 0.7 }]}
            accessibilityRole="button"
            accessibilityLabel="Activities overview"
          >
            <Ionicons name="list-outline" size={18} color={C.navy} />
            <Text style={[styles.headerBtnText, { color: C.navy }]}>Activities</Text>
          </Pressable>
          <Pressable
            onPress={() => router.push("/admin/logs" as any)}
            style={({ pressed }) => [styles.headerBtn, styles.headerBtnNav, !wideHeader && styles.headerBtnGrow, pressed && { opacity: 0.7 }]}
            accessibilityRole="button"
            accessibilityLabel="System logs"
          >
            <Ionicons name="document-text-outline" size={18} color={C.navy} />
            <Text style={[styles.headerBtnText, { color: C.navy }]}>Logs</Text>
          </Pressable>
          <Pressable
            onPress={() => router.push("/admin/latency" as any)}
            style={({ pressed }) => [styles.headerBtn, styles.headerBtnNav, !wideHeader && styles.headerBtnGrow, pressed && { opacity: 0.7 }]}
            accessibilityRole="button"
            accessibilityLabel="Latency tests"
          >
            <Ionicons name="speedometer-outline" size={18} color={C.navy} />
            <Text style={[styles.headerBtnText, { color: C.navy }]}>Latency</Text>
          </Pressable>
          {wideHeader && SignOutButton}
        </View>
      </View>

      {/* Summary row */}
      <View style={styles.summaryRow}>
        <View style={[styles.summaryCard, { backgroundColor: C.greenBg }]}>
          <Text style={[styles.summaryValue, { color: C.green }]}>
            {activeCount}
          </Text>
          <Text style={styles.summaryLabel}>Active</Text>
        </View>
        <View style={[styles.summaryCard, { backgroundColor: C.redBg }]}>
          <Text style={[styles.summaryValue, { color: C.red }]}>
            {inactiveCount}
          </Text>
          <Text style={styles.summaryLabel}>Inactive</Text>
        </View>
        <View
          style={[styles.summaryCard, { backgroundColor: C.brownBg }]}
          accessible
          accessibilityLabel={`${pendingCount} waiting for approval`}
        >
          <Text style={[styles.summaryValue, { color: C.brown }]}>
            {pendingCount}
          </Text>
          <Text style={styles.summaryLabel}>Pending</Text>
        </View>
        <View style={[styles.summaryCard, { backgroundColor: C.blueWash }]}>
          <Text style={[styles.summaryValue, { color: C.navy }]}>
            {teachers.length}
          </Text>
          <Text style={styles.summaryLabel}>Total</Text>
        </View>
      </View>

      {/* Maintenance mode (migration 26) */}
      <MaintenanceCard
        onDone={(message, detail, ok) => setToast({ message, detail, variant: ok ? "success" : "warning" })}
      />

      {/* Speech grading agreement (reviewed sessions only) */}
      <View style={styles.agreeCard} accessible>
        <Text style={styles.agreeLabel}>SPEECH GRADING</Text>
        {agreementError ? (
          <Text style={styles.agreeSub}>{`Couldn't load: ${agreementError}`}</Text>
        ) : !agreement ? (
          <Text style={styles.agreeSub}>Loading…</Text>
        ) : agreement.reviewedSessions === 0 ? (
          <Text style={styles.agreeSub}>
            {"No reviewed sessions yet. Teachers tap Done reviewing after checking a session's answers."}
          </Text>
        ) : (
          <>
            <Text style={styles.agreeText}>{agreementSentence(agreement, "the teachers")}</Text>
            <Text style={styles.agreeSub}>
              {agreement.reviewedSessions} reviewed session{agreement.reviewedSessions === 1 ? "" : "s"}
              {agreement.stillReview > 0 ? ` · ${agreement.stillReview} still marked Review, not counted` : ""}
            </Text>
          </>
        )}
      </View>

      {/* Teacher list */}
      <FlatList
        data={others}
        keyExtractor={(t) => t.id}
        ListHeaderComponent={
          pendingCount > 0 ? (
            <View style={styles.pendingSection}>
              <Text style={styles.sectionLabel}>PENDING APPROVAL · {pendingCount}</Text>
              <Text style={styles.pendingHint}>
                {"Teachers who signed up in the app. They can't sign in until you approve them. To leave one waiting, do nothing; accounts are never deleted."}
              </Text>
              {pending.map((t) => (
                <PendingCard key={t.id} teacher={t} onApprove={() => requestApprove(t)} onPress={() => openOptions(t)} />
              ))}
              {others.length > 0 && <Text style={[styles.sectionLabel, { marginTop: 8 }]}>TEACHERS</Text>}
            </View>
          ) : null
        }
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              loadTeachers();
            }}
            tintColor={C.navy}
          />
        }
        renderItem={({ item }) => (
          <TeacherCard teacher={item} onPress={() => openOptions(item)} />
        )}
        ListEmptyComponent={
          pendingCount > 0 ? null : <View style={styles.empty}>
            <Text style={styles.emptyTitle}>No teachers yet</Text>
            <Text style={styles.emptyBody}>
              Tap + Add to create the first teacher account.
            </Text>
          </View>
        }
      />

      {/* FAB — Add Teacher */}
      <Pressable
        onPress={() => router.push("/admin/add-teacher" as any)}
        style={({ pressed }) => [
          styles.fab,
          { bottom: Math.max(insets.bottom, 16) + 16 },
          pressed && { opacity: 0.85 },
        ]}
        accessibilityRole="button"
        accessibilityLabel="Add teacher"
      >
        <Ionicons name="add" size={24} color="#1A1200" />
        <Text style={styles.fabText}>Add Teacher</Text>
      </Pressable>

      {/* Toast */}
      <Toast
        message={toast?.message ?? ""}
        detail={toast?.detail}
        visible={!!toast}
        variant={toast?.variant ?? "success"}
        onDismiss={() => setToast(null)}
      />

      {/* ── Sign-out confirm sheet ────────────────────────────────────────── */}
      <Modal
        visible={signOutModal}
        animationType="slide"
        transparent
        onRequestClose={() => !signingOut && setSignOutModal(false)}
      >
        <View style={styles.modalOverlay}>
          <Pressable
            style={styles.backdrop}
            onPress={() => !signingOut && setSignOutModal(false)}
          />
          <View style={[styles.confirmSheet, { paddingBottom: Math.max(insets.bottom, 16) + 16 }]}>
            <View style={styles.handle} />

            {/* Icon */}
            <View style={[styles.confirmIconWrap, { backgroundColor: C.redBg }]}>
              <Ionicons name="log-out-outline" size={32} color={C.red} />
            </View>

            <Text style={styles.confirmTitle}>Sign Out?</Text>
            <Text style={styles.confirmBody}>
              You will be returned to the login screen. Any unsaved changes will be lost.
            </Text>

            <View style={[styles.confirmActions, { marginTop: 8 }]}>
              <Pressable
                onPress={() => setSignOutModal(false)}
                disabled={signingOut}
                style={({ pressed }) => [
                  styles.confirmBtn,
                  styles.confirmBtnCancel,
                  pressed && { opacity: 0.7 },
                ]}
              >
                <Text style={styles.confirmBtnCancelText}>Cancel</Text>
              </Pressable>

              <Pressable
                onPress={confirmSignOut}
                disabled={signingOut}
                style={({ pressed }) => [
                  styles.confirmBtn,
                  styles.confirmBtnDanger,
                  (signingOut || pressed) && { opacity: 0.75 },
                ]}
              >
                <Ionicons name="log-out-outline" size={16} color={C.red} />
                <Text style={[styles.confirmBtnActionText, { color: C.red }]}>
                  {signingOut ? "Signing out…" : "Yes, Sign Out"}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* ── Options sheet ─────────────────────────────────────────────────── */}
      <Modal
        visible={optionsModal}
        animationType="slide"
        transparent
        onRequestClose={() => setOptionsModal(false)}
      >
        <View style={styles.modalOverlay}>
          <Pressable
            style={styles.backdrop}
            onPress={() => setOptionsModal(false)}
          />
          <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 16) + 16 }]}>
            <View style={styles.handle} />
            <Text style={styles.sheetTitle}>
              {selected?.full_name || selected?.email}
            </Text>
            <Text style={styles.sheetSub}>{selected?.email}</Text>

            {/* Edit Info */}
            <Pressable
              onPress={() => {
                setOptionsModal(false);
                router.push({
                  pathname: "/admin/edit-teacher" as any,
                  params: {
                    id: selected?.id,
                    full_name: selected?.full_name ?? "",
                    title: selected?.title ?? "",
                    institution: selected?.institution ?? "",
                  },
                });
              }}
              style={({ pressed }) => [
                styles.optionBtn,
                pressed && { backgroundColor: C.bg },
              ]}
            >
              <View style={[styles.optionIcon, { backgroundColor: C.blueWash }]}>
                <Ionicons name="pencil-outline" size={18} color={C.navy} />
              </View>
              <Text style={styles.optionText}>Edit Info</Text>
              <Ionicons name="chevron-forward" size={16} color={C.muted} />
            </Pressable>

            {/* Reset Password */}
            <Pressable
              onPress={() => {
                setOptionsModal(false);
                router.push({
                  pathname: "/admin/reset-password" as any,
                  params: {
                    id: selected?.id,
                    full_name: selected?.full_name ?? "",
                    email: selected?.email ?? "",
                  },
                });
              }}
              style={({ pressed }) => [
                styles.optionBtn,
                pressed && { backgroundColor: C.bg },
              ]}
            >
              <View style={[styles.optionIcon, { backgroundColor: "#FFF4E0" }]}>
                <Ionicons name="lock-closed-outline" size={18} color="#B45309" />
              </View>
              <Text style={styles.optionText}>Reset Password</Text>
              <Ionicons name="chevron-forward" size={16} color={C.muted} />
            </Pressable>

            {/* Toggle active/inactive — opens custom confirm sheet */}
            <Pressable
              onPress={() => selected && requestToggle(selected)}
              style={({ pressed }) => [
                styles.optionBtn,
                pressed && { backgroundColor: C.bg },
              ]}
            >
              <View
                style={[
                  styles.optionIcon,
                  {
                    backgroundColor: selected?.is_active ? C.redBg : C.greenBg,
                  },
                ]}
              >
                <Ionicons
                  name={
                    selected?.is_active
                      ? "ban-outline"
                      : "checkmark-circle-outline"
                  }
                  size={18}
                  color={selected?.is_active ? C.red : C.green}
                />
              </View>
              <Text
                style={[
                  styles.optionText,
                  { color: selected?.is_active ? C.red : C.green },
                ]}
              >
                {selected?.is_active ? "Deactivate" : selected && isPending(selected) ? "Approve" : "Activate"}
              </Text>
              <Ionicons name="chevron-forward" size={16} color={C.muted} />
            </Pressable>

            <Pressable
              onPress={() => setOptionsModal(false)}
              style={({ pressed }) => [
                styles.cancelBtn,
                pressed && { opacity: 0.7 },
              ]}
            >
              <Text style={styles.cancelBtnText}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* ── Confirm sheet (activate / deactivate) ─────────────────────────── */}
      <Modal
        visible={confirmModal}
        animationType="slide"
        transparent
        onRequestClose={() => !confirming && setConfirmModal(false)}
      >
        <View style={styles.modalOverlay}>
          <Pressable
            style={styles.backdrop}
            onPress={() => !confirming && setConfirmModal(false)}
          />
          <View style={[styles.confirmSheet, { paddingBottom: Math.max(insets.bottom, 16) + 16 }]}>
            <View style={styles.handle} />

            {/* Icon */}
            <View
              style={[
                styles.confirmIconWrap,
                { backgroundColor: isDeactivating ? C.redBg : C.greenBg },
              ]}
            >
              <Ionicons
                name={isDeactivating ? "ban-outline" : "checkmark-circle-outline"}
                size={32}
                color={isDeactivating ? C.red : C.green}
              />
            </View>

            {/* Title */}
            <Text style={styles.confirmTitle}>
              {isDeactivating ? "Deactivate Teacher?" : isApproving ? "Approve Teacher?" : "Activate Teacher?"}
            </Text>

            {/* Teacher name pill */}
            <View style={styles.confirmNamePill}>
              <View style={[styles.confirmPillAvatar, !confirmTarget?.is_active && { backgroundColor: C.muted }]}>
                <Text style={styles.confirmPillAvatarText}>
                  {confirmTarget ? getInitials(confirmTarget.full_name || confirmTarget.email) : ""}
                </Text>
              </View>
              <View>
                <Text style={styles.confirmPillName}>
                  {confirmTarget?.full_name || confirmTarget?.email}
                </Text>
                <Text style={styles.confirmPillEmail}>{confirmTarget?.email}</Text>
              </View>
            </View>

            {/* Description */}
            <Text style={styles.confirmBody}>
              {isDeactivating
                ? "This teacher will no longer be able to sign in. Their students and sessions will remain intact and can be restored by reactivating the account."
                : isApproving
                  ? `This teacher signed up in the app on ${confirmTarget ? signedUpOn(confirmTarget.created_at) : ""}. Approving lets them sign in and use the app right away. You can deactivate the account later.`
                  : "This teacher will regain full access to their account, students, and sessions immediately."}
            </Text>

            {/* Actions */}
            <View style={styles.confirmActions}>
              <Pressable
                onPress={() => setConfirmModal(false)}
                disabled={confirming}
                style={({ pressed }) => [
                  styles.confirmBtn,
                  styles.confirmBtnCancel,
                  pressed && { opacity: 0.7 },
                ]}
              >
                <Text style={styles.confirmBtnCancelText}>Cancel</Text>
              </Pressable>

              <Pressable
                onPress={confirmToggle}
                disabled={confirming}
                style={({ pressed }) => [
                  styles.confirmBtn,
                  isDeactivating ? styles.confirmBtnDanger : styles.confirmBtnSuccess,
                  (confirming || pressed) && { opacity: 0.75 },
                ]}
              >
                <Ionicons
                  name={isDeactivating ? "ban-outline" : "checkmark-circle-outline"}
                  size={16}
                  color={isDeactivating ? C.red : C.green}
                />
                <Text
                  style={[
                    styles.confirmBtnActionText,
                    { color: isDeactivating ? C.red : C.green },
                  ]}
                >
                  {confirming
                    ? isDeactivating ? "Deactivating…" : "Activating…"
                    : isDeactivating ? "Yes, Deactivate" : "Yes, Activate"}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.bg },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },

  header: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 12,
    gap: 12,
    backgroundColor: C.white,
    borderBottomWidth: 1.5,
    borderBottomColor: C.border,
  },
  headerWide: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20 },
  headerTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  headerTitle: { flexShrink: 1 },
  headerNav: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  headerNavWide: { justifyContent: "flex-end" },
  headerBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
  },
  headerBtnNav: { backgroundColor: C.blueWash, borderWidth: 1.5, borderColor: "#C9DDF1" },
  headerBtnSignOut: { backgroundColor: C.redBg, borderWidth: 1.5, borderColor: "#F0CACA" },
  // phones: Activities / Logs share the row equally; on a very narrow screen
  // or with large text each takes a full row instead of truncating
  headerBtnGrow: { flexGrow: 1, flexBasis: 130 },
  headerBtnText: { fontFamily: fonts.heading, fontSize: 14, color: C.red },
  title: { fontFamily: fonts.heading, fontSize: 22, color: C.navy },
  subtitle: {
    fontFamily: fonts.mono,
    fontSize: 10,
    color: C.brown,
    letterSpacing: 0.5,
  },

  summaryRow: { flexDirection: "row", gap: 8, padding: 16, paddingBottom: 4 },
  summaryCard: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 4, // four cards (Active / Inactive / Pending / Total) fit at 320 dp
    alignItems: "center",
    gap: 2,
  },
  summaryValue: { fontFamily: fonts.heading, fontSize: 24 },
  summaryLabel: { fontFamily: fonts.body, fontSize: 11, color: C.ink },

  agreeCard: {
    marginHorizontal: 16,
    marginTop: 8,
    padding: 12,
    borderRadius: 12,
    backgroundColor: C.white,
    borderWidth: 1.5,
    borderColor: C.border,
    gap: 4,
  },
  agreeLabel: { fontFamily: fonts.mono, fontSize: 10, color: C.brown, letterSpacing: 0.5 },
  agreeText: { fontFamily: fonts.heading, fontSize: 15, color: C.navy, lineHeight: 21 },
  agreeSub: { fontFamily: fonts.body, fontSize: 12, color: C.muted },

  list: { padding: 16, gap: 12, paddingBottom: 100 },

  pendingSection: { gap: 12, marginBottom: 0 },
  sectionLabel: { fontFamily: fonts.mono, fontSize: 11, color: C.brown, letterSpacing: 1 },
  pendingHint: { fontFamily: fonts.body, fontSize: 12.5, color: C.ink, lineHeight: 18 },
  pendingCard: { borderColor: C.amberSoft, flexDirection: "column", alignItems: "stretch", gap: 12 },
  pendingInfo: { flexDirection: "row", alignItems: "center", gap: 12 },
  pendingDate: { fontFamily: fonts.mono, fontSize: 10, color: C.brown, marginTop: 2 },
  approveBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    minHeight: 44,
    borderRadius: 12,
    backgroundColor: C.greenBg,
    borderWidth: 1.5,
    borderColor: "#C9DFB2",
  },
  approveText: { fontFamily: fonts.heading, fontSize: 14, color: C.green },

  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: C.white,
    borderRadius: 14,
    padding: 14,
    borderWidth: 1.5,
    borderColor: C.border,
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: C.navy,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarText: { fontFamily: fonts.heading, fontSize: 16, color: C.white },
  cardInfo: { flex: 1, gap: 3 },
  cardNameRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  teacherName: {
    fontFamily: fonts.heading,
    fontSize: 15,
    color: C.navy,
    flex: 1,
  },
  teacherEmail: { fontFamily: fonts.body, fontSize: 12, color: C.muted },
  teacherMeta: { fontFamily: fonts.body, fontSize: 11, color: C.muted },
  badge: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 100 },
  badgeText: { fontFamily: fonts.mono, fontSize: 9 },

  empty: {
    alignItems: "center",
    justifyContent: "center",
    padding: 40,
    marginTop: 40,
    gap: 8,
  },
  emptyTitle: { fontFamily: fonts.heading, fontSize: 18, color: C.navy },
  emptyBody: {
    fontFamily: fonts.body,
    fontSize: 14,
    color: C.muted,
    textAlign: "center",
  },

  fab: {
    position: "absolute",
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: C.amber,
    borderRadius: 100,
    paddingHorizontal: 24,
    paddingVertical: 14,
    elevation: 4,
    shadowColor: C.amber,
    shadowOpacity: 0.4,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
  },
  fabText: { fontFamily: fonts.heading, fontSize: 15, color: "#1A1200" },

  // ── Shared modal primitives ─────────────────────────────────────────────────
  modalOverlay: { flex: 1, justifyContent: "flex-end" },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.45)",
  },
  handle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: C.border,
    alignSelf: "center",
    marginBottom: 4,
  },

  // ── Options sheet ───────────────────────────────────────────────────────────
  sheet: {
    backgroundColor: C.white,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 24,
    gap: 14,
  },
  sheetTitle: { fontFamily: fonts.heading, fontSize: 20, color: C.navy },
  sheetSub: {
    fontFamily: fonts.body,
    fontSize: 13,
    color: C.muted,
    marginTop: -8,
  },
  optionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingVertical: 14,
    paddingHorizontal: 4,
    borderRadius: 12,
  },
  optionIcon: {
    width: 40,
    height: 40,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  optionText: {
    flex: 1,
    fontFamily: fonts.heading,
    fontSize: 16,
    color: C.navy,
  },
  cancelBtn: {
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: "center",
    backgroundColor: C.bg,
    borderWidth: 1.5,
    borderColor: C.border,
  },
  cancelBtnText: { fontFamily: fonts.heading, fontSize: 15, color: C.navy },

  // ── Confirm sheet ───────────────────────────────────────────────────────────
  confirmSheet: {
    backgroundColor: C.white,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    padding: 24,
    gap: 16,
    alignItems: "center",
  },
  confirmIconWrap: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 8,
  },
  confirmTitle: {
    fontFamily: fonts.heading,
    fontSize: 22,
    color: C.navy,
    textAlign: "center",
  },

  // Teacher name pill inside confirm sheet
  confirmNamePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: C.bg,
    borderWidth: 1.5,
    borderColor: C.border,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 10,
    alignSelf: "stretch",
  },
  confirmPillAvatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: C.navy,
    alignItems: "center",
    justifyContent: "center",
  },
  confirmPillAvatarText: { fontFamily: fonts.heading, fontSize: 14, color: C.white },
  confirmPillName: { fontFamily: fonts.heading, fontSize: 15, color: C.navy },
  confirmPillEmail: { fontFamily: fonts.body, fontSize: 12, color: C.muted },

  confirmBody: {
    fontFamily: fonts.body,
    fontSize: 13.5,
    color: C.ink,
    textAlign: "center",
    lineHeight: 21,
    paddingHorizontal: 4,
  },

  // Action buttons row
  confirmActions: {
    flexDirection: "row",
    gap: 10,
    alignSelf: "stretch",
    marginTop: 4,
  },
  confirmBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderRadius: 14,
    paddingVertical: 14,
    borderWidth: 1.5,
  },
  confirmBtnCancel: {
    backgroundColor: C.bg,
    borderColor: C.border,
  },
  confirmBtnDanger: {
    backgroundColor: C.redBg,
    borderColor: C.red,
  },
  confirmBtnSuccess: {
    backgroundColor: C.greenBg,
    borderColor: C.green,
  },
  confirmBtnCancelText: {
    fontFamily: fonts.heading,
    fontSize: 15,
    color: C.navy,
  },
  confirmBtnActionText: {
    fontFamily: fonts.heading,
    fontSize: 15,
  },
});
