const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_123";
const BOB_UID = "bob_456";

const [emulatorHost, emulatorPortStr] = (
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085"
).split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

function validProfile(uid) {
  const now = new Date(Date.now() - 2000);
  return {
    userId: uid,
    displayName: "Alice",
    dailyGoalMinutes: 120,
    preferredIntervalMinutes: 50,
    preferredBreakMinutes: 10,
    dndAutoEnable: true,
    shieldAlertsEnabled: true,
    blockedPackages: ["com.instagram.android", "com.google.android.youtube"],
    allowedPackages: ["com.android.dialer"],
    streakDays: 3,
    lastFocusDate: "2026-12-01",
    unlockedBadges: ["first_session"],
    createdAt: now,
    updatedAt: now,
  };
}

function validSession(uid, status = "IN_PROGRESS") {
  const now = new Date(Date.now() - 2000);
  return {
    userId: uid,
    subject: "Organic Chemistry",
    taskTitle: "Finish Chapter 4 mechanisms",
    presetType: "DEEP",
    plannedMinutes: 50,
    focusedMinutes: 0,
    breakMinutes: 0,
    status,
    distractionCount: 0,
    ambientSound: "BROWN_NOISE",
    dndUsed: true,
    startHour: 9,
    dateKey: "2026-12-01",
    createdAt: now,
    updatedAt: now,
  };
}

function validTask(uid) {
  const now = new Date(Date.now() - 2000);
  return {
    userId: uid,
    title: "Solve 15 Calculus Integrals",
    subject: "Mathematics",
    priority: "HIGH",
    estimatedMinutes: 45,
    subtasks: ["Review integration by parts", "Solve problems 1-5"],
    completedSubtasks: 0,
    nextMicroAction: "Open notebook and write problem #1",
    completed: false,
    dateKey: "2026-12-01",
    createdAt: now,
    updatedAt: now,
  };
}

function validSchedule(uid) {
  const now = new Date(Date.now() - 2000);
  return {
    userId: uid,
    label: "Morning Deep Work",
    period: "MORNING",
    subject: "Physics",
    hour: 7,
    minute: 30,
    durationMinutes: 50,
    enabled: true,
    dndEnabled: true,
    daysOfWeek: [2, 3, 4, 5, 6],
    createdAt: now,
    updatedAt: now,
  };
}

test("Unauthenticated users cannot read or write any collection", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).get());
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).set(validProfile(ALICE_UID))
  );
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).collection("sessions").get()
  );
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).collection("tasks").get()
  );
});

test("Cross-user isolation blocks Bob from reading or writing Alice's data", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).set(validProfile(ALICE_UID))
  );
  await assertSucceeds(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("sessions")
      .doc("sess_1")
      .set(validSession(ALICE_UID))
  );

  await assertFails(bobDb.collection("users").doc(ALICE_UID).get());
  await assertFails(
    bobDb
      .collection("users")
      .doc(ALICE_UID)
      .update({ dailyGoalMinutes: 300, updatedAt: new Date(Date.now() - 500) })
  );
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("sessions").get()
  );
  await assertFails(
    bobDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("sessions")
      .doc("sess_bob")
      .set(validSession(BOB_UID))
  );
});

test("Profile create, partial update, shadow-field rejection, and future timestamp rejection", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const profileRef = aliceDb.collection("users").doc(ALICE_UID);

  await assertSucceeds(profileRef.set(validProfile(ALICE_UID)));

  // Partial update succeeds
  await assertSucceeds(
    profileRef.update({
      dailyGoalMinutes: 180,
      blockedPackages: ["com.instagram.android"],
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Reject immutable createdAt modification
  await assertFails(
    profileRef.update({
      createdAt: new Date(Date.now() - 100),
      updatedAt: new Date(Date.now() - 100),
    })
  );

  // Reject ghost field ("id" or "isAdmin")
  await assertFails(
    aliceDb
      .collection("users")
      .doc("alice_other")
      .set({ ...validProfile("alice_other"), isAdmin: true })
  );

  // Reject future timestamp
  const badFuture = validProfile(BOB_UID);
  badFuture.createdAt = new Date(Date.now() + 120000);
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  await assertFails(bobDb.collection("users").doc(BOB_UID).set(badFuture));
});

test("Focus sessions enforce terminal state locking and valid fields", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const sessionsCol = aliceDb
    .collection("users")
    .doc(ALICE_UID)
    .collection("sessions");

  await assertSucceeds(sessionsCol.doc("sess_1").set(validSession(ALICE_UID)));

  // Can transition from IN_PROGRESS to COMPLETED
  await assertSucceeds(
    sessionsCol.doc("sess_1").update({
      status: "COMPLETED",
      focusedMinutes: 50,
      breakMinutes: 10,
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Once COMPLETED, terminal state is locked
  await assertFails(
    sessionsCol.doc("sess_1").update({
      focusedMinutes: 99,
      updatedAt: new Date(Date.now() - 100),
    })
  );

  // Reject @DocumentId "id" key in payload
  await assertFails(
    sessionsCol.doc("sess_2").set({ id: "sess_2", ...validSession(ALICE_UID) })
  );
});

test("Distractions, tasks, and schedules allow owner CRUD and reject invalid payloads", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const userDoc = aliceDb.collection("users").doc(ALICE_UID);

  // Distraction create (immutable log)
  const distRef = userDoc.collection("distractions").doc("dist_1");
  await assertSucceeds(
    distRef.set({
      userId: ALICE_UID,
      sessionId: "sess_1",
      category: "SOCIAL_APP",
      sourceApp: "Instagram",
      note: "Checked reels reflexively",
      hourOfDay: 14,
      dateKey: "2026-12-01",
      createdAt: new Date(Date.now() - 1000),
    })
  );
  await assertFails(distRef.update({ note: "Edited" }));

  // Task create, list, and partial update
  const taskRef = userDoc.collection("tasks").doc("task_1");
  await assertSucceeds(taskRef.set(validTask(ALICE_UID)));
  await assertSucceeds(userDoc.collection("tasks").get());
  await assertSucceeds(
    taskRef.update({
      completedSubtasks: 2,
      completed: true,
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Schedule create and toggle update
  const schedRef = userDoc.collection("schedules").doc("sched_1");
  await assertSucceeds(schedRef.set(validSchedule(ALICE_UID)));
  await assertSucceeds(
    schedRef.update({
      enabled: false,
      updatedAt: new Date(Date.now() - 500),
    })
  );
});
