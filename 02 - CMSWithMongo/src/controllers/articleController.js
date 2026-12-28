const mongoose = require('mongoose');
const articleService = require('../services/article.service');

const ALLOWED_FIELDS = ['title', 'content', 'summary', 'category', 'tags', 'status', 'image', 'imageUrl'];

function pickArticleFields(body) {
    const picked = {};
    for (const key of ALLOWED_FIELDS) {
        if (body && Object.prototype.hasOwnProperty.call(body, key)) {
            picked[key] = body[key];
        }
    }
    return picked;
}

exports.index = async (req, res) => {
    try {
        const articles = await articleService.getAllArticles(req, res);
        res.json(articles);
    } catch (error) {
        console.error('Error listing articles:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
}

// step 2
exports.store = async (req, res) => {
    try {
        const article = await articleService.createArticle(pickArticleFields(req.body));
        res.status(201).json(article);
    } catch (error) {
        console.error('Error creating article:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
}

exports.update = async (req, res) => {
    try {
        const { id } = req.params;
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({ error: 'Invalid article ID format' });
        }
        const updatedData = pickArticleFields(req.body);

        // Check if the article exists first
        const existingArticle = await articleService.getArticleById(id);
        if (!existingArticle) {
            return res.status(404).json({ error: 'Article not found' });
        }

        const article = await articleService.updateArticle(id, updatedData);

        res.json(article);
    } catch (error) {
        console.error('Error updating article:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
}

exports.destroy = async (req, res) => {
    try {
        const { id } = req.params;
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({ error: 'Invalid article ID format' });
        }

        // Check if the article exists first
        const existingArticle = await articleService.getArticleById(id);
        if (!existingArticle) {
            return res.status(404).json({ error: 'Article not found' });
        }

        await articleService.deleteArticle(id);

        res.status(204).send(); // No content
    } catch (error) {
        console.error('Error deleting article:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
}

// Get single article by ID
exports.show = async (req, res) => {
    try {
        const { id } = req.params;
        
        const article = await articleService.getArticleById(id);
        if (!article) {
            return res.status(404).json({ error: 'Article not found' });
        }
        
        res.json(article);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
}