const express = require('express');
const mongoose = require('mongoose');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const MONGO_URL =
  process.env.MONGO_URL || 'mongodb://127.0.0.1:27017/projet-edition';

// MongoDB connection
mongoose
  .connect(MONGO_URL, {
    useNewUrlParser: true,
    useUnifiedTopology: true,
  })
  .then(() => {
    console.log('Connected to MongoDB');
  })
  .catch((err) => {
    console.error('MongoDB connection error:', err);
  });

// Simple note schema: one document storing the current text
const noteSchema = new mongoose.Schema(
  {
    content: {
      type: String,
      default: '',
    },
  },
  { timestamps: true }
);

const Note = mongoose.model('Note', noteSchema);

app.use(express.json());

// Serve the existing p5 sketch and assets from the project root
app.use(express.static(path.join(__dirname)));

// GET /api/note -> returns the current note content
app.get('/api/note', async (req, res) => {
  try {
    let note = await Note.findOne();
    if (!note) {
      note = await Note.create({ content: '' });
    }
    res.json({ content: note.content });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load note' });
  }
});

// POST /api/note -> saves the current note content
app.post('/api/note', async (req, res) => {
  try {
    const { content } = req.body;
    let note = await Note.findOne();
    if (!note) {
      note = new Note();
    }
    note.content = typeof content === 'string' ? content : '';
    await note.save();
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to save note' });
  }
});

app.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});

