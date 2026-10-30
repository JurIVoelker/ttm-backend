import z from "zod";

// Shared by the admin and leader edit endpoints — both update the same
// person-identity fields (see src/lib/credentials.ts).
export const UPDATE_USER_SCHEMA = z.object({
  id: z.string().min(1),
  email: z.email().optional(),
  fullName: z.string().min(3).max(100).optional(),
});
