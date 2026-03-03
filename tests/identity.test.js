const request = require("supertest");

const { app } = require("../dist/app");
const { prisma } = require("../dist/lib/prisma");
const { LINK_PRECEDENCE } = require("../dist/types/contact.types");

const createContact = async (data) => {
  return prisma.contact.create({
    data: {
      email: data.email,
      phoneNumber: data.phoneNumber,
      linkedId: data.linkedId ?? null,
      linkPrecedence: data.linkPrecedence,
      createdAt: data.createdAt
    }
  });
};

describe("GET /", () => {
  it("serves a homepage guide with identify endpoint instructions", async () => {
    const response = await request(app).get("/");

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.text).toContain("Bitespeed Identity Reconciliation");
    expect(response.text).toContain("/identify");
    expect(response.text).toContain("application/json");
  });
});

describe("POST /identify", () => {
  beforeAll(async () => {
    await prisma.$connect();
  });

  beforeEach(async () => {
    await prisma.contact.deleteMany();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("creates a new primary contact for a brand-new user", async () => {
    const response = await request(app).post("/identify").send({
      email: "  alice@example.com  ",
      phoneNumber: " 12345 "
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      contact: {
        primaryContactId: expect.any(Number),
        emails: ["alice@example.com"],
        phoneNumbers: ["12345"],
        secondaryContactIds: []
      }
    });

    const contacts = await prisma.contact.findMany();
    expect(contacts).toHaveLength(1);
    expect(contacts[0].linkPrecedence).toBe(LINK_PRECEDENCE.PRIMARY);
    expect(contacts[0].linkedId).toBeNull();
  });

  it("creates a secondary contact when email matches but phoneNumber is new", async () => {
    const primary = await createContact({
      email: "bob@example.com",
      phoneNumber: "11111",
      linkPrecedence: LINK_PRECEDENCE.PRIMARY,
      createdAt: new Date("2024-01-01T00:00:00.000Z")
    });

    const response = await request(app).post("/identify").send({
      email: "bob@example.com",
      phoneNumber: "22222"
    });

    expect(response.status).toBe(200);
    expect(response.body.contact.primaryContactId).toBe(primary.id);
    expect(response.body.contact.emails).toEqual(["bob@example.com"]);
    expect(response.body.contact.phoneNumbers).toEqual(["11111", "22222"]);

    const allContacts = await prisma.contact.findMany({
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    });
    expect(allContacts).toHaveLength(2);

    const createdSecondary = allContacts.find((contact) => contact.id !== primary.id);
    expect(createdSecondary).toBeDefined();
    expect(createdSecondary?.linkPrecedence).toBe(LINK_PRECEDENCE.SECONDARY);
    expect(createdSecondary?.linkedId).toBe(primary.id);
  });

  it("creates a secondary contact when phoneNumber matches but email is new", async () => {
    const primary = await createContact({
      email: "carol@example.com",
      phoneNumber: "77777",
      linkPrecedence: LINK_PRECEDENCE.PRIMARY,
      createdAt: new Date("2024-01-01T00:00:00.000Z")
    });

    const response = await request(app).post("/identify").send({
      email: "new-carol@example.com",
      phoneNumber: "77777"
    });

    expect(response.status).toBe(200);
    expect(response.body.contact.primaryContactId).toBe(primary.id);
    expect(response.body.contact.emails).toEqual(["carol@example.com", "new-carol@example.com"]);
    expect(response.body.contact.phoneNumbers).toEqual(["77777"]);
  });

  it("merges clusters and converts newer primaries to secondaries", async () => {
    const oldestPrimary = await createContact({
      email: "old@example.com",
      phoneNumber: "90001",
      linkPrecedence: LINK_PRECEDENCE.PRIMARY,
      createdAt: new Date("2023-01-01T00:00:00.000Z")
    });

    const newerPrimary = await createContact({
      email: "new@example.com",
      phoneNumber: "90002",
      linkPrecedence: LINK_PRECEDENCE.PRIMARY,
      createdAt: new Date("2024-01-01T00:00:00.000Z")
    });

    const newPrimarySecondary = await createContact({
      email: "cluster-two@example.com",
      phoneNumber: null,
      linkedId: newerPrimary.id,
      linkPrecedence: LINK_PRECEDENCE.SECONDARY,
      createdAt: new Date("2024-01-02T00:00:00.000Z")
    });

    const response = await request(app).post("/identify").send({
      email: "old@example.com",
      phoneNumber: "90002"
    });

    expect(response.status).toBe(200);
    expect(response.body.contact.primaryContactId).toBe(oldestPrimary.id);

    const mergedContacts = await prisma.contact.findMany({
      where: {
        id: {
          in: [oldestPrimary.id, newerPrimary.id, newPrimarySecondary.id]
        }
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    });

    const mergedPrimary = mergedContacts.find((contact) => contact.id === oldestPrimary.id);
    const downgradedPrimary = mergedContacts.find((contact) => contact.id === newerPrimary.id);

    expect(mergedPrimary?.linkPrecedence).toBe(LINK_PRECEDENCE.PRIMARY);
    expect(mergedPrimary?.linkedId).toBeNull();
    expect(downgradedPrimary?.linkPrecedence).toBe(LINK_PRECEDENCE.SECONDARY);
    expect(downgradedPrimary?.linkedId).toBe(oldestPrimary.id);
    expect(
      mergedContacts.filter((contact) => contact.linkPrecedence === LINK_PRECEDENCE.PRIMARY)
    ).toHaveLength(1);
  });

  it("does not create duplicate contacts for duplicate requests", async () => {
    const payload = {
      email: "duplicate@example.com",
      phoneNumber: "80808"
    };

    const first = await request(app).post("/identify").send(payload);
    const second = await request(app).post("/identify").send(payload);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);

    const contacts = await prisma.contact.findMany({
      where: {
        OR: [{ email: payload.email }, { phoneNumber: payload.phoneNumber }]
      }
    });

    expect(contacts).toHaveLength(1);
    expect(contacts[0].linkPrecedence).toBe(LINK_PRECEDENCE.PRIMARY);
  });

  it("handles simultaneous identify requests without creating multiple primaries", async () => {
    const payload = {
      email: "concurrent@example.com",
      phoneNumber: "55555"
    };

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => request(app).post("/identify").send(payload))
    );

    for (const response of responses) {
      expect(response.status).toBe(200);
    }

    const contacts = await prisma.contact.findMany({
      where: {
        OR: [{ email: payload.email }, { phoneNumber: payload.phoneNumber }]
      }
    });

    expect(contacts).toHaveLength(1);
    expect(contacts[0].linkPrecedence).toBe(LINK_PRECEDENCE.PRIMARY);
  });
});
