export default {
  extends: ["@commitlint/config-conventional"],
  ignores: [
    (message) =>
      message.startsWith(
        "feat(ddns)!: separate provisioning keys and scope DNS access by zone ID (#44)\n",
      ),
  ],
};
