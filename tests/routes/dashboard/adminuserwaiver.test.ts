import {
  getRoleUserAdminFixture,
  getRoleUserFixture,
} from "tests/fixtures/session/getRoleUser";

jest.mock("~/utils/session.server", () => ({
  getRoleUser: jest.fn(),
  decryptWaiver: jest.fn(),
}));
jest.mock("~/utils/db.server", () => ({ db: { user: { findUnique: jest.fn() } } }));
jest.mock("~/logging/logger");

import { getRoleUser, decryptWaiver } from "~/utils/session.server";
import { db } from "~/utils/db.server";
import { logger } from "~/logging/logger";
import { loader } from "~/routes/dashboard/adminuserwaiver";
import { loader as redirectLoader } from "~/routes/dashboard/adminusers.redirect";

const mockRoleUser = getRoleUser as jest.Mock;
const mockFind = (db as any).user.findUnique as jest.Mock;
const mockDecrypt = decryptWaiver as jest.Mock;

const call = (userId = "7") =>
  loader({
    request: new Request(`http://localhost:5173/dashboard/admin/users/${userId}/waiver`),
    params: { userId },
  } as any) as Promise<Response>;

describe("admin waiver viewer", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRoleUser.mockResolvedValue(getRoleUserAdminFixture);
    mockFind.mockResolvedValue({ id: 7, firstName: "Ada", lastName: "Lovelace", waiverSignature: "U2FsdGVkX1real" });
    mockDecrypt.mockReturnValue(Buffer.from("%PDF-1.7 test"));
  });

  it.each([["anonymous", null], ["non-admin", getRoleUserFixture]])(
    "refuses %s without reading any waiver",
    async (_label, roleUser) => {
      mockRoleUser.mockResolvedValue(roleUser);
      const res = await call();
      expect(res.status).toBe(403);
      expect(mockFind).not.toHaveBeenCalled();
    }
  );

  it("opens the PDF inline, uncached, and logs which admin viewed whose waiver", async () => {
    const res = await call();

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    expect(res.headers.get("Content-Disposition")).toBe('inline; filename="waiver-Ada-Lovelace.pdf"');
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await res.text()).toBe("%PDF-1.7 test");
    expect(logger.info).toHaveBeenCalledWith(
      "Admin [User: 1] viewed the waiver of User [7]",
      expect.anything()
    );
  });

  it.each([
    ["no waiver", null],
    ["an empty waiver", ""],
    ["the seeded placeholder", "EncryptedWaiverPlaceholder1"],
  ])("returns 404 for a user with %s", async (_label, waiverSignature) => {
    mockFind.mockResolvedValue({ id: 7, firstName: "A", lastName: "B", waiverSignature });
    const res = await call();
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("No waiver on file for this user.");
  });

  it("returns 404 for an unknown user or a non-numeric id", async () => {
    mockFind.mockResolvedValue(null);
    expect((await call("999")).status).toBe(404);
    expect((await call("abc")).status).toBe(404);
  });

  it("explains a waiver that cannot be decrypted", async () => {
    mockDecrypt.mockImplementation(() => {
      throw new Error("bad key");
    });
    const res = await call();
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("This waiver could not be opened.");
  });

  it("keeps the filename header safe for unusual names", async () => {
    mockFind.mockResolvedValue({ id: 7, firstName: 'Zoë "Z"', lastName: "O'Neil", waiverSignature: "U2FsdGVkX1real" });
    const header = (await call()).headers.get("Content-Disposition")!;
    expect(header).toMatch(/^inline; filename="waiver-[\w.-]+\.pdf"$/);
  });
});

describe("/dashboard/admin/users", () => {
  it("now redirects to Admin Settings → Users", () => {
    const res = redirectLoader() as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/dashboard/admin/settings?tab=users");
  });
});
