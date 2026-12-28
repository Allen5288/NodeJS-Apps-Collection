const User = require("../model/user");

function toPublicUser(user) {
  const obj = typeof user.toObject === "function" ? user.toObject() : { ...user };
  delete obj.password;
  delete obj.tokens;
  delete obj.token;
  delete obj.__v;
  return obj;
}

exports.register = async (req) => {
  const { name, email, password } = req.body || {};
  if (typeof name !== "string" || typeof email !== "string" || typeof password !== "string") {
    return { status: 400, body: { error: "name, email, and password are required" } };
  }
  const user = new User({ name: name.trim(), email: email.trim().toLowerCase(), password });
  try {
    await user.save();
    return { status: 201, body: { message: "User registered successfully", payload: toPublicUser(user) } };
  } catch (error) {
    if (error.code === 11000) {
      return { status: 409, body: { error: "Account already exists" } };
    }
    return { status: 400, body: { error: "Registration failed" } };
  }
};

exports.login = async (req) => {
  const { email, password } = req.body || {};
  if (typeof email !== "string" || typeof password !== "string") {
    return { status: 400, body: { error: "Email and password are required" } };
  }
  try {
    const user = await User.findByCredentials(email.trim().toLowerCase(), password);
    if (!user) {
      return { status: 401, body: { error: "Invalid email or password" } };
    }
    const token = user.generateAuthToken();
    return { status: 200, body: { user: toPublicUser(user), token } };
  } catch (error) {
    return { status: 401, body: { error: "Invalid email or password" } };
  }
};

exports.logout = async (req) => {
  try {
    req.user.tokens = req.user.tokens.filter((token) => token !== req.token);
    await req.user.save();
    return { status: 200, body: { message: "Logged out successfully" } };
  } catch (error) {
    return { status: 400, body: { error: error.message } };
  }
};

exports.showMe = async (req) => {
  try {
    const user = await User.findById(req.user._id).select("-password -__v");
    if (!user) {
      return { status: 404, body: { error: "User not found" } };
    }
    return { status: 200, body: user };
  } catch (error) {
    return { status: 400, body: { error: error.message } };
  }
};
