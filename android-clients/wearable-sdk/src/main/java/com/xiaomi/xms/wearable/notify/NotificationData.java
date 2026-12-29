package com.xiaomi.xms.wearable.notify;

import android.os.Parcel;
import android.os.Parcelable;

/**
 * @author user
 */
public class NotificationData implements Parcelable {
    public static final Creator<NotificationData> CREATOR = new Creator<NotificationData>() {
        @Override
        public NotificationData createFromParcel(Parcel in) {
            return new NotificationData(in);
        }

        @Override
        public NotificationData[] newArray(int size) {
            return new NotificationData[size];
        }
    };
    public String title;
    public String message;

    public NotificationData() {
    }

    protected NotificationData(Parcel in) {
        title = in.readString();
        message = in.readString();
    }

    public NotificationData(String title, String message) {
        this.title = title;
        this.message = message;
    }

    public String getTitle() {
        return title;
    }

    public void setTitle(String title) {
        this.title = title;
    }

    public String getMessage() {
        return message;
    }

    public void setMessage(String message) {
        this.message = message;
    }

    @Override
    public void writeToParcel(Parcel dest, int flags) {
        dest.writeString(title);
        dest.writeString(message);
    }

    @Override
    public int describeContents() {
        return 0;
    }
}
