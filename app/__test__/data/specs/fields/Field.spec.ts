import { describe, expect, test } from "bun:test";
import { baseFieldConfigSchema, Field } from "../../../../src/data/fields/Field";
import { fieldTestSuite } from "data/fields/field-test-suite";
import { bunTestRunner } from "adapter/bun/test";
import { stripMark } from "core/utils/schema";

describe("[data] Field", async () => {
   class FieldSpec extends Field {
      getSchema() {
         return baseFieldConfigSchema;
      }
   }

   test("fieldSpec", () => {
      expect(new FieldSpec("test").schema()).toEqual({
         name: "test",
         type: "text",
         nullable: true, // always true
         dflt: undefined, // never using default value
      });
   });

   fieldTestSuite(bunTestRunner, FieldSpec, { defaultValue: "test", schemaType: "text" });

   test("default config", async () => {
      const config = baseFieldConfigSchema.template({});
      expect(stripMark(new FieldSpec("test").config)).toEqual(config as any);
   });

   test("transformPersist (specific)", async () => {
      const required = new FieldSpec("test", { required: true });
      const requiredDefault = new FieldSpec("test", {
         required: true,
         default_value: "test",
      });

      await expect(
         required.transformPersist(null, undefined as any, undefined as any),
      ).rejects.toThrow();
      await expect(
         required.transformPersist(undefined, undefined as any, undefined as any),
      ).rejects.toThrow();

      // works because it has a default value
      await expect(
         requiredDefault.transformPersist(null, undefined as any, undefined as any),
      ).resolves.toBeDefined();
      await expect(
         requiredDefault.transformPersist(undefined, undefined as any, undefined as any),
      ).resolves.toBeDefined();
   });
});
