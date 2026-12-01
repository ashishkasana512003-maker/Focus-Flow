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

const [emulatorHost, emulatorPortStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

function validProfilePayload(uid, ts) {
  return {
    userId: uid,
    displayName: "Alice Student",
    email: "alice@example.com",
    dailyGoalMinutes: 360,
    weeklyChallengeTargetMinutes: 1500,
    focusPoints: 120,
    currentStreakDays: 3,
    longestStreakDays: 7,
    totalFocusMinutes: 450,
    lastStudyDate: "2026-12-01",
    unlockedBadges: ["first_session"],
    distractingApps: ["com.instagram.android", "com.google.android.youtube"],
    quietHoursStartHour: 23,
    quietHoursEndHour: 7,
    remindersEnabled: true,
    createdAt: ts,
    updatedAt: ts,
  };
}

function validSubjectPayload(uid, ts) {
  return {
    userId: uid,
    name: "Algorithms & Data Structures",
    colorHex: "#3B82F6",
    goalHoursPerWeek: 10,
    totalMinutesStudied: 120,
    notes: "Review dynamic programming and graph traversal.",
    nextRevisionDate: "2026-12-03",
    priority: "HIGH",
    createdAt: ts,
    updatedAt: ts,
  };
}

function validSessionPayload(uid, ts) {
  return {
    userId: uid,
    subjectId: "subj_1",
    subjectName: "Algorithms & Data Structures",
    mode: "POMODORO_25_5",
    durationMinutes: 25,
    durationSeconds: 1500,
    targetMinutes: 25,
    status: "COMPLETED",
    deepFocusUsed: true,
    focusScore: 95,
    dateKey: "2026-12-01",
    createdAt: ts,
    updatedAt: ts,
  };
}

function validPlanPayload(uid, ts) {
  return {
    userId: uid,
    dateKey: "2026-12-01",
    dailyGoalSummary: "Balanced 4-hour deep focus plan covering Algorithms and Linear Algebra.",
    habitAnalysis: "Strong morning focus; avoid late-night interruptions.",
    recommendations: ["Take 5-minute walk breaks", "Review Algorithms before 2 PM"],
    blocks: [
      {
        id: "b1",
        title: "Algorithms Deep Work",
        subjectName: "Algorithms & Data Structures",
        startTime: "09:00",
        durationMinutes: 50,
        blockType: "STUDY",
        completed: false,
      },
      {
        id: "b2",
        title: "Mindful Stretch Break",
        subjectName: "Break",
        startTime: "09:50",
        durationMinutes: 10,
        blockType: "BREAK",
        completed: false,
      },
    ],
    createdAt: ts,
    updatedAt: ts,
  };
}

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

test("Unauthenticated users: denied all reads and writes", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  const ts = new Date(Date.now() - 1000);

  await assertFails(unauthDb.collection("users").doc(ALICE_UID).get());
  await assertFails(unauthDb.collection("users").get());
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).set(validProfilePayload(ALICE_UID, ts)));
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).collection("subjects").get());
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).collection("sessions").get());
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).collection("plans").get());
});

test("UserProfile: owner create, partial update, PII isolation, and shadow-field rejection", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const ts = new Date(Date.now() - 5000);

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).set(validProfilePayload(ALICE_UID, ts))
  );
  await assertSucceeds(aliceDb.collection("users").doc(ALICE_UID).get());

  // Partial update of dailyGoalMinutes & distractingApps succeeds
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).update({
      dailyGoalMinutes: 480,
      distractingApps: ["com.instagram.android"],
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // List on /users denied to prevent user enumeration
  await assertFails(aliceDb.collection("users").get());

  // Cross-user PII read/write denied
  await assertFails(bobDb.collection("users").doc(ALICE_UID).get());
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).update({
      dailyGoalMinutes: 60,
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Ghost field & future timestamp rejected
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      isAdmin: true,
      updatedAt: new Date(Date.now() - 1000),
    })
  );
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      dailyGoalMinutes: 200,
      updatedAt: new Date(Date.now() + 60000),
    })
  );
});

test("Subjects: owner CRUD, list query, immutable fields, and cross-user denial", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const ts = new Date(Date.now() - 5000);

  const subjRef = aliceDb.collection("users").doc(ALICE_UID).collection("subjects").doc("subj_1");
  await assertSucceeds(subjRef.set(validSubjectPayload(ALICE_UID, ts)));

  // Subcollection list succeeds for owner (including empty/filtered)
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("subjects").get()
  );

  // Partial update of notes/goal succeeds
  await assertSucceeds(
    subjRef.update({
      goalHoursPerWeek: 12,
      notes: "Completed chapter 4",
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Incrementing totalMinutesStudied succeeds
  await assertSucceeds(
    subjRef.update({
      totalMinutesStudied: 170,
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Reject @DocumentId "id" inside body
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("subjects").doc("subj_2").set({
      ...validSubjectPayload(ALICE_UID, ts),
      id: "subj_2",
    })
  );

  // Reject mutating createdAt
  await assertFails(
    subjRef.update({
      createdAt: new Date(Date.now() - 100),
      updatedAt: new Date(Date.now() - 100),
    })
  );

  // Cross-user access denied
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("subjects").get()
  );
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("subjects").doc("subj_1").delete()
  );
});

test("Sessions: owner create/list/delete, terminal immutability (no update), cross-user denial", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const ts = new Date(Date.now() - 5000);

  const sessRef = aliceDb.collection("users").doc(ALICE_UID).collection("sessions").doc("sess_1");
  await assertSucceeds(sessRef.set(validSessionPayload(ALICE_UID, ts)));
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("sessions").get()
  );

  // Terminal state lock: update must fail even for owner
  await assertFails(
    sessRef.update({
      durationMinutes: 999,
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Cross-user read/create denied
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("sessions").get()
  );
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("sessions").doc("sess_2").set(validSessionPayload(BOB_UID, ts))
  );

  await assertSucceeds(sessRef.delete());
});

test("Plans: owner create, partial block toggle update, and cross-user denial", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const ts = new Date(Date.now() - 5000);

  const planRef = aliceDb.collection("users").doc(ALICE_UID).collection("plans").doc("2026-12-01");
  await assertSucceeds(planRef.set(validPlanPayload(ALICE_UID, ts)));
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("plans").get()
  );

  // Toggle block completion via partial update
  const updatedBlocks = validPlanPayload(ALICE_UID, ts).blocks;
  updatedBlocks[0].completed = true;
  await assertSucceeds(
    planRef.update({
      blocks: updatedBlocks,
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Cross-user access denied
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("plans").doc("2026-12-01").get()
  );
});
