// A staff booking must use the same confirmation path as the public form, and that path must defer
// through next/server after() so the counter action is not held up by Resend or Twilio.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

function functionBody(file: string, name: string): ts.Block {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name && statement.body) return statement.body;
  }
  assert.fail(`no function named ${name} in ${file}`);
}

function findCall(body: ts.Node, name: string): ts.CallExpression | null {
  let found: ts.CallExpression | null = null;
  const visit = (node: ts.Node) => {
    if (found) return;
    if (ts.isCallExpression(node)) {
      const expression = node.expression;
      const called = ts.isIdentifier(expression) ? expression.text : ts.isPropertyAccessExpression(expression) ? expression.name.text : null;
      if (called === name) {
        found = node;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
}

function calls(body: ts.Node, name: string): boolean {
  return findCall(body, name) !== null;
}

test("the staff booking action uses the shared confirmation helper", () => {
  const action = join(process.cwd(), "src", "app", "actions", "appointments.ts");
  assert.ok(calls(functionBody(action, "createAppointmentForCustomer"), "sendBookingConfirmation"));
});

test("the shared confirmation helper defers both channels through after", () => {
  const email = join(process.cwd(), "src", "lib", "appointment-email.ts");
  const body = functionBody(email, "sendBookingConfirmation");
  const deferred = findCall(body, "after");
  assert.ok(deferred, "the helper must schedule work with after()");
  const callback = deferred.arguments[0];
  assert.ok(callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)), "after() must receive a callback");
  assert.ok(calls(callback.body, "sendAppointmentEmail"), "the email send must be inside after()");
  assert.ok(calls(callback.body, "sendAppointmentPhone"), "the phone send must be inside after()");
});
