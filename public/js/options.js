/* Fixed lists of choices. */

// meals per day -> rows in the weekly plan
export const MEAL_ROWS = {1: ['dinner'], 2: ['lunch', 'dinner'], 3: ['breakfast', 'lunch', 'dinner']};
// options for the household question
export const MEAL_CHOICES = [[1, '1 meal', 'Dinner'], [2, '2 meals', 'Lunch and dinner'], [3, '3 meals', 'Breakfast, lunch and dinner']];

// keys must match DIETS and ALLERGENS in server.js
export const DIET_OPTIONS = [['vegetarian', 'Vegetarian'], ['vegan', 'Vegan'], ['pescatarian', 'Pescatarian'], ['glutenFree', 'Gluten-free'], ['dairyFree', 'Dairy-free']];
export const AVOID_OPTIONS = [['nuts', 'Nuts'], ['eggs', 'Eggs'], ['shellfish', 'Shellfish'], ['soy', 'Soy']];
// extra diets for the "+" button: [key, label, Spoonacular's name]
export const EXTRA_DIETS = [['keto', 'Keto', 'ketogenic'], ['paleo', 'Paleo', 'paleolithic'], ['primal', 'Primal', 'primal'], ['whole30', 'Whole30', 'whole 30'], ['lowFodmap', 'Low FODMAP', 'fodmap friendly']];

// cooking time filter
export const TIME_OPTIONS = [['', 'Any cooking time'], [15, 'Max 15 min'], [30, 'Max 30 min'], [45, 'Max 45 min'], [60, 'Max 60 min']];
