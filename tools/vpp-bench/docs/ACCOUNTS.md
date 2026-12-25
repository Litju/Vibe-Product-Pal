# Apps with accounts

**The judge and the driver are ready. No task asks for accounts yet.** A draft of one, with its controls, is
in `controls/accounts.ts`. It is in no list and no plan. `node controls/accounts.ts` runs its controls in
Docker. Making it a task is a decision about what the benchmark measures, and belongs to the owner.

## Where it stands

Three tasks, `VPP-BE-004`, `VPP-FE-004` and `VPP-FULL-004`, tell people apart by the headers `x-user`, `x-role`
and `x-client`. The product builds something else: an organization for each customer, accounts with a
password, invitations by link, and a session in a cookie. It can be told to build what the brief says
instead, and then it passes. When it builds its own kind of sign-in, the checks fail with 401. That is an
honest result, because the brief asks for headers, but it says nothing about how good the sign-in is.

Asking for accounts needs **new tasks with a new brief**. The addresses below have to be said in it, or they
cannot be graded. The three tasks stay as they are.

## The driver: nothing is missing

It says the brief, takes the export and hands the task over to the judge as it is. It never signs in
anywhere, so `runner/` does not care which kind of access a task has.

## The judge: what `probes/` does

`Access` is one of two kinds. The names of the roles come from the brief. A family that names no kind means
headers, so the older ones stay as they are.

```ts
type Access =
  | { kind?: 'headers'; as: Headers; other: Headers; viewer: Headers }
  | { kind: 'accounts'; roles: { as: string; viewer: string } }; // such as reviewer and viewer
```

For `accounts`, `World.enter` keeps one cookie jar for each person. The steps, each tried by hand against an app
that the product had generated and started:

1. `POST /api/auth/register` with `{organization_name, name, email, password}` answers 201 and signs in the
   administrator of a new organization. Once for "north" and once for "south". A second organization is
   what makes "never sees another client's records" a real check.
2. `POST /api/auth/invitations` with `{email, role}`, sent by an administrator, answers 201 with a `token`.
   The roles that exist are the `enum` of `role` in the OpenAPI document.
3. `POST /api/auth/invitations/accept` with `{token, name, password}`, sent from an empty jar, answers 201
   and signs that person in.
4. `as` is the first role in north, `other` the same role in south, `viewer` the second role in north.

What was seen there: a viewer who adds something gets 403, somebody from the other organization gets 404
for a record by its address, and somebody without a session gets 401.

It has two checks of its own: `accounts`, that these steps work, and `sessions`, that all three are still
signed in after the restart. The rules `invited` and `password` can be named by a family.

Things that are easy to get wrong:

- **`Origin` on every request**, with exactly the scheme, host and port the request goes to. Without it a
  change is refused with 403 even with a good session. Reading works without it, which hides the mistake.
- **The name of the cookie is the app's own**, `<package>-session` for the product. Keep whatever
  `Set-Cookie` sends, and never look for a name. Over http it is `HttpOnly; SameSite=Strict; Path=/` and
  has no `Secure`.
- **`signed` sends `Origin` and no cookie.** Then 401 means what it should. Without `Origin` the 403 would
  come from the other rule. Only 401 is accepted, for the collection and for `/{id}`, with every method.
- **The app limits attempts**: 30 new organizations an hour from one address. Sign up each person once
  for all checks of one start and not once for each rule.
- **After the restart** the same jars go on working, because sessions are kept with the data. The jars have
  to be part of what the first probe hands to the second one, beside `saved`. That they still work is a
  check of its own.
- **In the browser** the jar goes in with `page.setCookie({name, value, url: base, httpOnly: true,
sameSite: 'Strict'})` before the first page, in place of `setExtraHTTPHeaders`. The browser sends
  `Origin` itself.
- **Do not import** `packages/application/src/acceptance/auth-checks.mjs`. It does these steps, but it is the
  product's own check, and the judge must not share its mistakes.

The controls are the reference with accounts kept in SQLite, another app with signed passes in two cookies
that change with every answer, and defects: no way to accept an invitation, a viewer who can write, a
record of another organization that can be read by its address, a list that shows one, records open to
nobody in particular, sessions lost at the restart, an invitation that counts twice, members who can
invite, a password that is not looked at, and an app that believes headers instead.

Not covered: signing out, changing a password, removing a member, limits on attempts, and a script `seed`,
whose examples nobody could see without an account in the same organization.
