/**
 * העבודה המתוזמנת של תזמוני הבקשות הרוחביות. טוענת את HtlBulkScheduleRunner בשמו ולא בהפניה ישירה,
 * כדי שעבודות ממתינות לא יחסמו פריסה של שאר המחלקות (Salesforce חוסמת פריסת מחלקה שעבודה מתוזמנת תלויה בה).
 * את המחלקה הזו עצמה לא משנים.
 */
public class HtlBulkScheduleJob implements Schedulable {
    public void execute(SchedulableContext sc) {
        Type t = Type.forName('HtlBulkScheduleRunner');
        if (t != null) ((Schedulable) t.newInstance()).execute(sc);
    }
}
